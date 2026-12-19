/**
 * One reading of a document into its framework's fields, start to finish: the job's context, the
 * document's passages, a model call per domain, and the fields stored as the document's current
 * reading. Runs on the worker as the service role (packages/worker/src/document-analysis-job.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { definitionGraph, domainContext, extractionRequest, priorWords, readAnswer, type AnalysisChunk, type Extractor } from './extract';
import { cleanFramework } from './framework';
import { effectiveState, roleEffect, type FamilyMember } from './overlay';
import type { ExtractedField } from './types';

type Row = Record<string, any>;

export interface AnalyzeOptions {
  extractor: Extractor;
  /** Domains read at once. */
  concurrency?: number;
  signal?: AbortSignal;
}

export interface AnalyzeResult {
  status: 'READY' | 'FAILED';
  fields: number;
  found: number;
  model: string | null;
  message: string | null;
}

async function rpc<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** Every passage of a document, in order. */
export async function documentPassages(supabase: SupabaseClient, documentId: string): Promise<AnalysisChunk[]> {
  const chunks: AnalysisChunk[] = [];
  for (let offset = 0; offset < 20000; offset += 500) {
    const page = await rpc<Row[] | null>(supabase, 'document_chunks_list', { p_document_id: documentId, p_section_id: null, p_limit: 500, p_offset: offset });
    for (const row of page || []) {
      const locator = row.locator && typeof row.locator === 'object' ? row.locator : {};
      chunks.push({
        id: row.id, seq: Number(row.seq), kind: row.kind, text: row.text, charStart: Number(row.char_start), charEnd: Number(row.char_end),
        page: typeof locator.page === 'number' ? locator.page : null,
        path: Array.isArray(locator.path) ? locator.path.map(String) : [],
        tags: Array.isArray(row.tags) ? row.tags : [],
      });
    }
    if (!page || page.length < 500) break;
  }
  return chunks;
}

function mapStoredField(row: Row): ExtractedField {
  return {
    fieldCode: row.field_code, status: row.status, value: row.value ?? null, note: row.note ?? null,
    confidence: row.confidence == null ? null : Number(row.confidence), citations: row.citations ?? [], definitions: row.definitions ?? [],
    source: row.source === 'PERSON' ? 'PERSON' : 'MODEL',
  };
}

export async function analyzeDocument(supabase: SupabaseClient, extractionId: string, options: AnalyzeOptions): Promise<AnalyzeResult> {
  const context = await rpc<Row | null>(supabase, 'document_analysis_job_context', { p_extraction_id: extractionId });
  if (!context) throw new Error('The reading was not found.');
  if (context.extraction.status === 'READY') return { status: 'READY', fields: context.extraction.field_count, found: 0, model: context.extraction.model, message: 'Already read.' };
  const definition = cleanFramework(context.framework.definition);
  const document = context.document as Row;
  const member = context.member as Row | null;
  const overlay = context.extraction.mode === 'OVERLAY';

  await rpc(supabase, 'document_analysis_set_status', { p_extraction_id: extractionId, p_status: 'RUNNING', p_message: null });
  try {
    const chunks = await documentPassages(supabase, document.id);
    if (chunks.length === 0) throw new Error('The document has no passages to read. Read it again from the file first.');
    const graph = definitionGraph(chunks);

    // An amendment is read knowing what is in force before it.
    let prior: ReturnType<typeof priorWords> = [];
    if (overlay) {
      const before: FamilyMember[] = (Array.isArray(context.family) ? context.family : [])
        .filter((other: Row) => roleEffect(other.role) !== 'VERSION')
        .filter((other: Row) => !member?.effective_date || !other.effective_date || other.effective_date <= member.effective_date)
        .map((other: Row) => ({
          documentId: other.document_id, title: other.title, role: other.role, label: other.label ?? null, seq: Number(other.seq),
          effectiveDate: other.effective_date ?? null, fields: Array.isArray(other.fields) ? other.fields.map(mapStoredField) : null,
        }));
      prior = priorWords(definition, effectiveState(before, member?.effective_date ?? null).fields);
    }

    const fields: ExtractedField[] = [];
    const failed: string[] = [];
    let model: string | null = null;
    const domains = [...definition.domains];
    const work = async () => {
      while (domains.length) {
        options.signal?.throwIfAborted();
        const domain = domains.shift()!;
        const domainCtx = domainContext(definition, domain, chunks, graph);
        const request = extractionRequest({
          definition, context: domainCtx, documentTitle: document.title, typeName: document.type_name,
          role: member?.role ?? null, overlay, prior,
        });
        try {
          const { answer, model: used } = await options.extractor(request);
          model = used;
          fields.push(...readAnswer(answer, domainCtx, graph, overlay));
        } catch (error) {
          if ((error as Error)?.name === 'AbortError') throw error;
          failed.push(`${domain.label}: ${(error as Error)?.message || 'the model could not be reached'}`);
          if ((error as { fatal?: boolean })?.fatal) throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 2, definition.domains.length) }, work));
    if (fields.length === 0) throw new Error(failed.join(' ') || 'Nothing was read.');

    const message = failed.length ? `Some domains could not be read and are left out: ${failed.join(' ')}` : null;
    options.signal?.throwIfAborted();
    await rpc(supabase, 'document_analysis_store', {
      p_extraction_id: extractionId,
      p_model: model,
      p_message: message,
      p_fields: fields.map((field) => ({
        fieldCode: field.fieldCode, status: field.status, value: field.value, note: field.note, confidence: field.confidence,
        citations: field.citations, definitions: field.definitions,
      })),
    });
    return { status: 'READY', fields: fields.length, found: fields.filter((field) => field.status === 'FOUND').length, model, message };
  } catch (error) {
    const message = (error as Error)?.message || 'The reading failed.';
    if ((error as Error)?.name !== 'AbortError') {
      await rpc(supabase, 'document_analysis_set_status', { p_extraction_id: extractionId, p_status: 'FAILED', p_message: message }).catch(() => undefined);
    }
    throw error;
  }
}
