import type { SupabaseClient } from '@supabase/supabase-js';
import { analyzeDocument, type Extractor } from '@tapestrai/graphql/src/lib/document-analysis';
import { extractorFromEnv } from './document-analyzer';
import { JobError, type JobHandler } from './worker';

/**
 * document.analyze: reads one document into its framework's fields (docs/DOCUMENT_ANALYSIS.md).
 * Queued by Analyze on the document's Scorecard tab, and by document.process when the type's
 * framework reads every new document.
 */
export function documentAnalyzeHandler(
  supabase: SupabaseClient,
  env: Record<string, string | undefined> = process.env,
  makeExtractor: (clientId: string | null, userId: string | null) => Extractor | null = (clientId, userId) => extractorFromEnv(env, { clientId, userId }),
): JobHandler {
  return async (run, job) => {
    const extractionId = typeof run.payload.extractionId === 'string' ? run.payload.extractionId : '';
    if (!extractionId) throw new JobError('The job has no extractionId.');
    // The reading must be the job's client's own before any of the document is read or sent to a model.
    const found = await supabase.rpc('document_analysis_job_context', { p_extraction_id: extractionId });
    if (found.error) throw new Error(found.error.message);
    const context = found.data as { extraction?: { client_id?: unknown } } | null;
    if (!context?.extraction || !run.clientId || context.extraction.client_id !== run.clientId) {
      throw new JobError('This client has no reading with that id.');
    }
    const extractor = makeExtractor(run.clientId, run.requestedBy);
    if (!extractor) {
      await supabase.rpc('document_analysis_set_status', { p_extraction_id: extractionId, p_status: 'FAILED', p_message: 'No model is set up: ANTHROPIC_API_KEY is not set for the worker.' });
      throw new JobError('ANTHROPIC_API_KEY is not set for the worker, so documents cannot be analyzed.');
    }
    try {
      const result = await analyzeDocument(supabase, extractionId, { extractor, signal: job?.signal });
      return { ...result };
    } catch (error) {
      if ((error as { fatal?: boolean })?.fatal) throw new JobError((error as Error).message);
      throw error;
    }
  };
}
