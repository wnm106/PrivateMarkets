/**
 * Guided onboarding (docs/ONBOARDING.md): the New records page's catalog, its Check and its Create.
 */
import type { Context } from '../context';
import { FLOW_KEYS, type FlowKey } from '../lib/onboarding/flows';
import type { OnboardingInput } from '../lib/onboarding/plan';
import { createOnboarding, loadOnboardingCatalog, previewOnboarding } from '../lib/onboarding/store';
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

function failure(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The records were not created.';
  const pg = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message, code: pg === '42501' ? 'FORBIDDEN' : 'ONBOARDING_FAILED' };
}

export const onboardingResolvers = {
  Query: {
    onboardingCatalog: async (_: unknown, args: { flow: string }, context: Context) =>
      loadOnboardingCatalog(context.supabase, flowOf(args.flow), await clientOrNull(context)),
    onboardingPreview: async (_: unknown, args: { flow: string; input: unknown }, context: Context) =>
      (await previewOnboarding(context.supabase, flowOf(args.flow), inputOf(args.input), { clientId: await clientOrNull(context), today: todayIso() })).plan,
  },
  Mutation: {
    createOnboarding: async (_: unknown, args: { flow: string; input: unknown }, context: Context) => {
      try {
        const clientId = await resolveEntityClientId(context);
        const result = await createOnboarding(context.supabase, flowOf(args.flow), inputOf(args.input), { clientId, userId: context.user?.id || null, today: todayIso() });
        return { ok: true, data: result, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [failure(error)] };
      }
    },
  },
};
