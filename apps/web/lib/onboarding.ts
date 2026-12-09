/**
 * Guided onboarding on the page: the New records page's catalog, Check and Create (docs/ONBOARDING.md).
 * What each tab tells the assistant is built in packages/graphql/src/lib/onboarding/tabs.ts.
 */
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import type { FlowKey } from '@tapestrai/graphql/src/lib/onboarding/flows';
import type { OnboardingCatalog, OnboardingInput, OnboardingPlan } from '@tapestrai/graphql/src/lib/onboarding/plan';

export type { FlowKey, OnboardingCatalog, OnboardingInput, OnboardingPlan };

const CATALOG = `query OnboardingCatalog($flow: String!) { onboardingCatalog(flow: $flow) }`;
const PREVIEW = `query OnboardingPreview($flow: String!, $input: JSON!) { onboardingPreview(flow: $flow, input: $input) }`;
const CREATE = `mutation CreateOnboarding($flow: String!, $input: JSON!) { createOnboarding(flow: $flow, input: $input) { ok data errors { message code } } }`;

const problem = (error: unknown) => (error ? (error as { message?: string }).message || 'The request failed.' : '');

export async function loadOnboardingCatalog(flow: FlowKey): Promise<{ catalog: OnboardingCatalog | null; error: string }> {
  const result = await graphqlQuery<{ onboardingCatalog: OnboardingCatalog }>(CATALOG, { flow }, 'network-only');
  return { catalog: result.data?.onboardingCatalog || null, error: problem(result.error) };
}

export async function previewOnboarding(flow: FlowKey, input: OnboardingInput): Promise<{ plan: OnboardingPlan | null; error: string }> {
  const result = await graphqlQuery<{ onboardingPreview: OnboardingPlan }>(PREVIEW, { flow, input }, 'network-only');
  return { plan: result.data?.onboardingPreview || null, error: problem(result.error) };
}

export interface CreatedRecord { ref: string; id: string; domain: string; code: string; name: string }

export async function createOnboarding(flow: FlowKey, input: OnboardingInput): Promise<{ created: CreatedRecord[]; plan: OnboardingPlan | null; error: string }> {
  const result = await graphqlMutation<{ createOnboarding: { ok: boolean; data: { plan: OnboardingPlan; created: CreatedRecord[] } | null; errors: Array<{ message: string }> } }>(CREATE, { flow, input });
  const outcome = result.data?.createOnboarding;
  return {
    created: outcome?.data?.created || [],
    plan: outcome?.data?.plan || null,
    error: problem(result.error) || outcome?.errors?.[0]?.message || (outcome?.ok ? '' : 'The records were not created.'),
  };
}
