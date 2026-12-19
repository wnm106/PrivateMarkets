import type { SupabaseClient } from '@supabase/supabase-js';
import { checkDraft, draftPrompt, type Drafter, type DraftRequest, type Extractor } from '@tapestrai/graphql/src/lib/document-analysis';
import { loadAnalysisConfig } from '@tapestrai/graphql/src/lib/document-analysis-store';
import { drafterFromEnv, extractorFromEnv } from './document-analyzer';
import { JobError, type JobHandler } from './worker';

/**
 * document.draft: drafts language that lifts one criterion of a document to a tier, then reads the
 * drafted words back and scores them (docs/DOCUMENT_ANALYSIS.md, "Strengthening an agreement").
 * Queued by Draft language on the document's Negotiation tab, with everything the model is given.
 */
export function documentDraftHandler(
  supabase: SupabaseClient,
  env: Record<string, string | undefined> = process.env,
  makeModels: (clientId: string | null, userId: string | null) => { drafter: Drafter | null; extractor: Extractor | null } = (clientId, userId) => ({
    drafter: drafterFromEnv(env, { clientId, userId }),
    extractor: extractorFromEnv(env, { clientId, userId }),
  }),
): JobHandler {
  return async (run, job) => {
    const draftId = typeof run.payload.draftId === 'string' ? run.payload.draftId : '';
    if (!draftId) throw new JobError('The job has no draftId.');
    const found = await supabase.rpc('document_clause_draft_context', { p_draft_id: draftId });
    if (found.error) throw new Error(found.error.message);
    const draft = found.data as Record<string, any> | null;
    // The draft must be the job's client's own before any of it is sent to a model.
    if (!draft || !run.clientId || draft.client_id !== run.clientId) throw new JobError('This client has no draft with that id.');
    if (draft.status === 'READY') return { status: 'READY' };
    const store = (status: string, extra: Record<string, unknown> = {}) => supabase.rpc('document_clause_draft_store', {
      p_draft_id: draftId, p_status: status, p_model: null, p_proposed: null, p_explanation: null, p_verification: null, p_message: null, ...extra,
    });
    const { drafter, extractor } = makeModels(run.clientId, run.requestedBy);
    if (!drafter || !extractor) {
      await store('FAILED', { p_message: 'No model is set up: ANTHROPIC_API_KEY is not set for the worker.' });
      throw new JobError('ANTHROPIC_API_KEY is not set for the worker, so language cannot be drafted.');
    }
    await store('RUNNING');
    try {
      const request = draft.request as DraftRequest;
      const document = draft.document as Record<string, any>;
      const config = await loadAnalysisConfig(supabase, document.type_id, draft.client_id, null);
      if (!config.framework || !config.playbook || config.problems.length) throw new JobError(config.problems.join(' ') || 'Nothing to score the draft with.');
      job?.signal.throwIfAborted();
      const { answer, model } = await drafter(draftPrompt(request, document.title));
      job?.signal.throwIfAborted();
      const check = await checkDraft({
        framework: config.framework, playbook: config.playbook, request, proposedText: answer.proposedText,
        documentTitle: document.title, typeName: document.type_name, extractor,
      });
      await store('READY', {
        p_model: model, p_proposed: answer.proposedText, p_explanation: answer.explanation, p_verification: check,
        p_message: check.reaches ? null : `Read back, the draft reaches ${check.tierReached.toLowerCase()}, not ${request.targetTier.toLowerCase()}. Draft it again or change it by hand.`,
      });
      return { status: 'READY', reaches: check.reaches, tierReached: check.tierReached };
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') await store('FAILED', { p_message: (error as Error)?.message || 'The draft failed.' });
      if ((error as { fatal?: boolean })?.fatal) throw new JobError((error as Error).message);
      throw error;
    }
  };
}
