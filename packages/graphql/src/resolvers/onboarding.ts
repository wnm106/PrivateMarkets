/**
 * Guided onboarding (docs/ONBOARDING.md): the New records page's catalog, its Check and its Create.
 */
import type { Context } from '../context';
import { FLOW_KEYS, type FlowKey } from '../lib/onboarding/flows';
import type { OnboardingInput } from '../lib/onboarding/plan';
import {
  createOnboarding, discardOnboardingDraft, listOnboardingRuns, loadOnboardingCatalog, loadOnboardingRun, openRunsForRecord,
  previewOnboarding, saveOnboardingDraft,
} from '../lib/onboarding/store';
import { resolveEntityClientId } from './schema-scope';

const todayIso = () => new Date().toISOString().slice(0, 10);

function flowOf(value: string): FlowKey {
  const key = String(value || '').trim().toUpperCase() as FlowKey;
  if (!FLOW_KEYS.includes(key)) throw new Error(`Unknown onboarding flow ${value}: use ${FLOW_KEYS.join(', ')}.`);
  return key;
}

function inputOf(value: unknown): OnboardingInput {
  const input = value && typeof value === 'object' ? (value as OnboardingInput) : null;
  if (!input || !input.root || typeof input.root !== 'object') throw new Error('Give the record to set up (input.root).');
  return input;
}

/** The client new records go to; while it cannot be told (a member of several), shared catalog only. */
async function clientOrNull(context: Context): Promise<string | null> {
  try {
    return await resolveEntityClientId(context);
  } catch {
    return null;
  }
}

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };
const datesOf = (args: Dates) => ({ asOf: args.asOfDate || null, known: args.knowledgeDate || null });

/** The name a run shows as started by: the caller's display name, else their email. */
async function callerName(context: Context): Promise<string | null> {
  const id = context.user?.id;
  if (!id) return null;
  try {
    const { data } = await context.supabase.schema('tenancy').from('profiles').select('display_name').eq('id', id).maybeSingle();
    return (data as { display_name?: string | null } | null)?.display_name || context.user?.email || null;
  } catch {
    return context.user?.email || null;
  }
}

function failure(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The records were not created.';
  const pg = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message, code: pg === '42501' ? 'FORBIDDEN' : 'ONBOARDING_FAILED' };
}

export const onboardingResolvers = {
  Query: {
    onboardingCatalog: async (_: unknown, args: { flow: string }, context: Context) =>
      loadOnboardingCatalog(context.supabase, flowOf(args.flow), await clientOrNull(context)),
    onboardingPreview: async (_: unknown, args: { flow: string; input: unknown } & Dates, context: Context) =>
      (await previewOnboarding(context.supabase, flowOf(args.flow), inputOf(args.input), { clientId: await clientOrNull(context), today: todayIso(), ...datesOf(args) })).plan,
    onboardingRuns: async (_: unknown, args: Dates, context: Context) =>
      listOnboardingRuns(context.supabase, { clientId: await clientOrNull(context), today: todayIso(), ...datesOf(args) }),
    onboardingRun: async (_: unknown, args: { id: string } & Dates, context: Context) =>
      loadOnboardingRun(context.supabase, args.id, { clientId: await clientOrNull(context), today: todayIso(), ...datesOf(args) }),
    onboardingRunsForRecord: async (_: unknown, args: { entityId: string } & Dates, context: Context) =>
      openRunsForRecord(context.supabase, args.entityId, { clientId: await clientOrNull(context), today: todayIso(), ...datesOf(args) }),
  },
  Mutation: {
    createOnboarding: async (_: unknown, args: { flow: string; input: unknown; runId?: string | null; allowGaps?: boolean | null } & Dates, context: Context) => {
      try {
        const clientId = await resolveEntityClientId(context);
        const result = await createOnboarding(context.supabase, flowOf(args.flow), inputOf(args.input), {
          clientId, userId: context.user?.id || null, userName: await callerName(context), today: todayIso(),
          runId: args.runId || null, allowGaps: Boolean(args.allowGaps), ...datesOf(args),
        });
        return { ok: true, data: result, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [failure(error)] };
      }
    },
    saveOnboardingDraft: async (_: unknown, args: { flow: string; input: unknown; runId?: string | null }, context: Context) => {
      try {
        const clientId = await resolveEntityClientId(context);
        const run = await saveOnboardingDraft(context.supabase, flowOf(args.flow), inputOf(args.input), { clientId, userId: context.user?.id || null, userName: await callerName(context), runId: args.runId || null });
        return { ok: true, data: { run }, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [failure(error)] };
      }
    },
    discardOnboardingDraft: async (_: unknown, args: { runId: string }, context: Context) => {
      try {
        const run = await discardOnboardingDraft(context.supabase, args.runId, context.user?.id || null);
        return { ok: true, data: { run }, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [failure(error)] };
      }
    },
  },
};
