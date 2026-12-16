import type { Context } from '../context';
import { tagInteraction } from '../lib/crm-email';
import {
  addRaiseInvestor, createAffiliation, createCompany, createContact, createRaise, decideSignal, decideStaged, excludeRecords,
  linkRoleRecords, loadCrmBook, makeCompaniesForRoleRecords, matchAddresses, publishEmail, saveInteraction, setCompanyValues,
  setRaiseInvestor, type InteractionInput, type NewContactInput, type PublishEmailInput,
} from '../lib/crm-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

function signedIn(context: Context) {
  if (!context.user) throw new Error('Not authenticated');
}

async function rpc<T>(context: Context, name: string, args: Record<string, unknown>, what: string): Promise<T> {
  const { data, error } = await context.supabase.rpc(name, args);
  if (error) throw new Error(`${what} ${error.message}`);
  return data as T;
}

export const crmResolvers = {
  Query: {
    crmBook: async (_: unknown, args: Dates, context: Context) => {
      signedIn(context);
      return loadCrmBook(context.supabase, args, context.user?.id ?? null);
    },
    crmInteraction: async (_: unknown, args: { id: string }, context: Context) => {
      signedIn(context);
      return rpc(context, 'crm_interaction', { p_id: args.id }, 'The interaction could not be read.');
    },
    crmSearch: async (_: unknown, args: { query: string; limit?: number | null }, context: Context) => {
      signedIn(context);
      return rpc(context, 'crm_search', { p_query: args.query, p_limit: args.limit ?? 50 }, 'The search failed.');
    },
    crmMatchAddresses: async (_: unknown, args: { addresses: string[] }, context: Context) => {
      signedIn(context);
      return matchAddresses(context, args.addresses);
    },
  },
  Mutation: {
    crmSaveInteraction: async (_: unknown, args: { input: InteractionInput }, context: Context) => {
      signedIn(context);
      return saveInteraction(context, args.input);
    },
    crmRemoveInteraction: async (_: unknown, args: { id: string }, context: Context) => {
      signedIn(context);
      await rpc(context, 'crm_remove_interaction', { p_id: args.id }, 'The interaction could not be removed.');
      return true;
    },
    crmTagInteraction: async (_: unknown, args: { id: string; add?: string[] | null; remove?: string[] | null }, context: Context) => {
      signedIn(context);
      return tagInteraction(context, args);
    },
    crmPublishEmail: async (_: unknown, args: { input: PublishEmailInput }, context: Context) => {
      signedIn(context);
      return publishEmail(context, args.input);
    },
    crmDecideStaged: async (
      _: unknown,
      args: { id: string; action: string; contactId?: string | null; note?: string | null; contact?: NewContactInput | null },
      context: Context,
    ) => {
      signedIn(context);
      return decideStaged(context, args);
    },
    crmCreateContact: async (_: unknown, args: { input: NewContactInput }, context: Context) => {
      signedIn(context);
      return createContact(context, args.input);
    },
    crmCreateAffiliation: async (
      _: unknown,
      args: { input: { contactId: string; companyId: string; role?: string | null; title?: string | null; primary?: boolean | null; start?: string | null } },
      context: Context,
    ) => {
      signedIn(context);
      return createAffiliation(context, args.input);
    },
    crmCreateCompany: async (_: unknown, args: { input: { name: string; values?: Record<string, string> | null; roleRecordIds?: string[] | null } }, context: Context) => {
      signedIn(context);
      if (!String(args.input?.name || '').trim()) throw new Error('Give the company a name.');
      return createCompany(context, args.input);
    },
    crmLinkRoleRecords: async (_: unknown, args: { companyId: string; recordIds: string[] }, context: Context) => {
      signedIn(context);
      return linkRoleRecords(context, args.companyId, args.recordIds);
    },
    crmMakeCompanies: async (_: unknown, args: { recordIds: string[] }, context: Context) => {
      signedIn(context);
      return makeCompaniesForRoleRecords(context, args.recordIds);
    },
    crmSaveInternalDomains: async (_: unknown, args: { domains: string[] }, context: Context) => {
      signedIn(context);
      return rpc<string[]>(context, 'crm_save_internal_domains', { p_domains: args.domains }, 'The domains could not be saved.');
    },
    crmSetCompany: async (_: unknown, args: { companyId: string; values: Record<string, string | null>; reason?: string | null }, context: Context) => {
      signedIn(context);
      return setCompanyValues(context, args);
    },
    crmDecideSignal: async (
      _: unknown,
      args: { interactionId: string; signalType: string; action: string; task?: { subject?: string | null; dueOn?: string | null; companyId?: string | null; teamMember?: string | null } | null },
      context: Context,
    ) => {
      signedIn(context);
      return decideSignal(context, args);
    },
    crmExcludeRecords: async (_: unknown, args: { recordIds: string[]; exclude: boolean; reason?: string | null }, context: Context) => {
      signedIn(context);
      return excludeRecords(context, args);
    },
    crmCreateRaise: async (_: unknown, args: { input: Parameters<typeof createRaise>[1] }, context: Context) => {
      signedIn(context);
      return createRaise(context, args.input);
    },
    crmAddRaiseInvestor: async (_: unknown, args: { input: Parameters<typeof addRaiseInvestor>[1] }, context: Context) => {
      signedIn(context);
      return addRaiseInvestor(context, args.input);
    },
    crmSetRaiseInvestor: async (_: unknown, args: { input: Parameters<typeof setRaiseInvestor>[1] }, context: Context) => {
      signedIn(context);
      return setRaiseInvestor(context, args.input);
    },
  },
};
