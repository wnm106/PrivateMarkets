/**
 * Guided onboarding on the page: the New records page's catalog, Check and Create (docs/ONBOARDING.md).
 * What each tab tells the assistant is built in packages/graphql/src/lib/onboarding/tabs.ts.
 */
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import type { FlowKey } from '@tapestrai/graphql/src/lib/onboarding/flows';
import type { OnboardingCatalog, OnboardingInput, OnboardingPlan } from '@tapestrai/graphql/src/lib/onboarding/plan';
import type { OnboardingRun } from '@tapestrai/graphql/src/lib/onboarding/runs';

export type { FlowKey, OnboardingCatalog, OnboardingInput, OnboardingPlan, OnboardingRun };

/** The user's As Of and Known: values on file are read at them. */
export interface Dates { asOfDate?: string | null; knowledgeDate?: string | null }

const CATALOG = `query OnboardingCatalog($flow: String!) { onboardingCatalog(flow: $flow) }`;
const PREVIEW = `query OnboardingPreview($flow: String!, $input: JSON!, $asOfDate: Date, $knowledgeDate: DateTime) { onboardingPreview(flow: $flow, input: $input, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const CREATE = `mutation CreateOnboarding($flow: String!, $input: JSON!, $runId: ID, $allowGaps: Boolean, $asOfDate: Date, $knowledgeDate: DateTime) { createOnboarding(flow: $flow, input: $input, runId: $runId, allowGaps: $allowGaps, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { ok data errors { message code } } }`;
const RUNS = `query OnboardingRuns($asOfDate: Date, $knowledgeDate: DateTime) { onboardingRuns(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const RUN = `query OnboardingRun($id: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { onboardingRun(id: $id, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const RUNS_FOR_RECORD = `query OnboardingRunsForRecord($entityId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { onboardingRunsForRecord(entityId: $entityId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const SAVE_DRAFT = `mutation SaveOnboardingDraft($flow: String!, $input: JSON!, $runId: ID) { saveOnboardingDraft(flow: $flow, input: $input, runId: $runId) { ok data errors { message code } } }`;
const DISCARD_DRAFT = `mutation DiscardOnboardingDraft($runId: ID!) { discardOnboardingDraft(runId: $runId) { ok data errors { message code } } }`;

const problem = (error: unknown) => (error ? (error as { message?: string }).message || 'The request failed.' : '');

export async function loadOnboardingCatalog(flow: FlowKey): Promise<{ catalog: OnboardingCatalog | null; error: string }> {
  const result = await graphqlQuery<{ onboardingCatalog: OnboardingCatalog }>(CATALOG, { flow }, 'network-only');
  return { catalog: result.data?.onboardingCatalog || null, error: problem(result.error) };
}

export async function previewOnboarding(flow: FlowKey, input: OnboardingInput, dates: Dates = {}): Promise<{ plan: OnboardingPlan | null; error: string }> {
  const result = await graphqlQuery<{ onboardingPreview: OnboardingPlan }>(PREVIEW, { flow, input, ...dates }, 'network-only');
  return { plan: result.data?.onboardingPreview || null, error: problem(result.error) };
}

export interface CreatedRecord { ref: string; id: string; domain: string; code: string; name: string }

export async function createOnboarding(
  flow: FlowKey,
  input: OnboardingInput,
  options: Dates & { runId?: string | null; allowGaps?: boolean } = {},
): Promise<{ created: CreatedRecord[]; plan: OnboardingPlan | null; run: OnboardingRun | null; note: string; error: string }> {
  const result = await graphqlMutation<{ createOnboarding: { ok: boolean; data: { plan: OnboardingPlan; created: CreatedRecord[]; run: OnboardingRun | null; runError?: string } | null; errors: Array<{ message: string }> } }>(
    CREATE, { flow, input, runId: options.runId || null, allowGaps: Boolean(options.allowGaps), asOfDate: options.asOfDate || null, knowledgeDate: options.knowledgeDate || null });
  const outcome = result.data?.createOnboarding;
  return {
    created: outcome?.data?.created || [],
    plan: outcome?.data?.plan || null,
    run: outcome?.data?.run || null,
    note: outcome?.data?.runError || '',
    error: problem(result.error) || outcome?.errors?.[0]?.message || (outcome?.ok ? '' : 'The records were not created.'),
  };
}

type RunResult = { ok: boolean; data: { run: OnboardingRun } | null; errors: Array<{ message: string }> };
const runOutcome = (result: { data?: Record<string, RunResult> | null; error?: unknown }, key: string, fallback: string) => {
  const outcome = result.data?.[key];
  return { run: outcome?.data?.run || null, error: problem(result.error) || outcome?.errors?.[0]?.message || (outcome?.ok ? '' : fallback) };
};

/** Keep what is filled in as a draft: nothing is created. */
export async function saveOnboardingDraft(flow: FlowKey, input: OnboardingInput, runId?: string | null): Promise<{ run: OnboardingRun | null; error: string }> {
  return runOutcome(await graphqlMutation<Record<string, RunResult>>(SAVE_DRAFT, { flow, input, runId: runId || null }), 'saveOnboardingDraft', 'The draft was not saved.');
}

export async function discardOnboardingDraft(runId: string): Promise<{ run: OnboardingRun | null; error: string }> {
  return runOutcome(await graphqlMutation<Record<string, RunResult>>(DISCARD_DRAFT, { runId }), 'discardOnboardingDraft', 'The draft was not discarded.');
}

/** Drafts and runs with something left to finish. */
export async function loadOnboardingRuns(dates: Dates = {}): Promise<{ runs: OnboardingRun[] | null; error: string }> {
  const result = await graphqlQuery<{ onboardingRuns: OnboardingRun[] }>(RUNS, { ...dates }, 'network-only');
  return { runs: result.data?.onboardingRuns || (result.error ? null : []), error: problem(result.error) };
}

/** One run, ready to reopen, with its flow's catalog. */
export async function loadOnboardingRun(id: string, dates: Dates = {}): Promise<{ run: OnboardingRun | null; catalog: OnboardingCatalog | null; error: string }> {
  const result = await graphqlQuery<{ onboardingRun: { run: OnboardingRun; catalog: OnboardingCatalog } | null }>(RUN, { id, ...dates }, 'network-only');
  const found = result.data?.onboardingRun;
  return { run: found?.run || null, catalog: found?.catalog || null, error: problem(result.error) || (result.data && !found ? 'That onboarding is not on file, or you cannot see it.' : '') };
}

/** The open runs that made a record. */
export async function loadRunsForRecord(entityId: string, dates: Dates = {}): Promise<OnboardingRun[]> {
  const result = await graphqlQuery<{ onboardingRunsForRecord: OnboardingRun[] }>(RUNS_FOR_RECORD, { entityId, ...dates }, 'network-only');
  return result.data?.onboardingRunsForRecord || [];
}
