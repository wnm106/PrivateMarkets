import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { seededJson } from './fixtures';
import { analyzeDocument } from './pipeline';
import type { ExtractionRequest, RawAnswer } from './extract';

const passages = [
  { id: 'c1', seq: 1, kind: 'DEFINITION', text: '"Required Lenders" means Lenders holding more than 50% of the Loans.', char_start: 0, char_end: 70, locator: { page: 3, path: ['ARTICLE I'] }, tags: ['term:required lenders'] },
  { id: 'c2', seq: 2, kind: 'CLAUSE', text: 'Section 9.02(b). No amendment shall subordinate the Liens securing the Obligations without the consent of each Lender directly and adversely affected thereby.', char_start: 80, char_end: 240, locator: { page: 88, path: ['ARTICLE IX', 'Section 9.02'] }, tags: [] },
];

function fakeDatabase(mode: 'FULL' | 'OVERLAY' = 'FULL') {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'document_analysis_job_context') {
        return {
          data: {
            extraction: { id: 'x1', status: 'QUEUED', mode, client_id: 'client-1' },
            document: { id: 'doc-1', title: 'Amendment No. 2', type_name: 'Credit agreement' },
            framework: { definition: seededJson().framework },
            member: mode === 'OVERLAY' ? { role: 'AMENDMENT', effective_date: '2026-06-01' } : null,
            family: mode === 'OVERLAY'
              ? [{ document_id: 'ca', title: 'Credit Agreement', role: 'ORIGINAL', seq: 1, effective_date: '2025-03-01', fields: [{ field_code: 'spread_bps', status: 'FOUND', value: 575 }] }]
              : [],
          },
          error: null,
        };
      }
      if (fn === 'document_chunks_list') return { data: (args.p_offset as number) > 0 ? [] : passages, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { supabase, calls };
}

describe('analyzeDocument', () => {
  it('reads every domain, checks the citations and stores the reading', async () => {
    const { supabase, calls } = fakeDatabase();
    const requests: ExtractionRequest[] = [];
    const extractor = async (request: ExtractionRequest): Promise<{ answer: RawAnswer; model: string }> => {
      requests.push(request);
      if (request.domain !== 'LME') return { answer: { fields: [] }, model: 'test-model' };
      const ref = /\[(P\d+)\] ARTICLE IX/.exec(request.prompt)?.[1] ?? 'P1';
      return {
        answer: { fields: [{ code: 'serta_blocker', status: 'FOUND', text: 'ALL_LENDERS_FULL', quotes: [{ ref, quote: 'subordinate the Liens securing the Obligations without the consent of each Lender directly and adversely affected' }], confidence: 0.9 }] },
        model: 'test-model',
      };
    };
    const result = await analyzeDocument(supabase, 'x1', { extractor });
    expect(requests.map((request) => request.domain).sort()).toEqual(['BASKETS', 'COVENANTS', 'ECONOMICS', 'LME', 'REPORTING']);
    expect(result.status).toBe('READY');
    expect(result.found).toBe(1);
    const store = calls.find((call) => call.fn === 'document_analysis_store')!;
    const fields = store.args.p_fields as Array<Record<string, any>>;
    const serta = fields.find((field) => field.fieldCode === 'serta_blocker')!;
    expect(serta.value).toBe('ALL_LENDERS_FULL');
    expect(serta.citations[0]).toMatchObject({ chunkId: 'c2', page: 88, verified: true });
    expect(fields.filter((field) => field.status === 'UNCLEAR').length).toBe(fields.length - 1);
    expect(calls.map((call) => call.fn)).toContain('document_analysis_set_status');
  });

  it('tells an amendment what is in force before it', async () => {
    const { supabase } = fakeDatabase('OVERLAY');
    const prompts: string[] = [];
    await analyzeDocument(supabase, 'x1', {
      extractor: async (request) => {
        prompts.push(request.prompt);
        return { answer: { fields: [] }, model: 'test-model' };
      },
    });
    const economics = prompts.find((prompt) => prompt.includes('Domain: Economics and structure'))!;
    expect(economics).toMatch(/- spread_bps: 575 bps/);
    expect(economics).toMatch(/NOT_ADDRESSED/);
  });

  it('keeps what it read when one domain fails, and says which', async () => {
    const { supabase, calls } = fakeDatabase();
    await analyzeDocument(supabase, 'x1', {
      concurrency: 1,
      extractor: async (request) => {
        if (request.domain === 'BASKETS') throw new Error('overloaded');
        return { answer: { fields: [] }, model: 'test-model' };
      },
    });
    const store = calls.find((call) => call.fn === 'document_analysis_store')!;
    expect(store.args.p_message).toMatch(/Negative covenants and baskets: overloaded/);
  });

  it('marks the reading failed when nothing could be read', async () => {
    const { supabase, calls } = fakeDatabase();
    await expect(analyzeDocument(supabase, 'x1', { extractor: async () => { throw new Error('no key'); } })).rejects.toThrow(/no key/);
    expect(calls.some((call) => call.fn === 'document_analysis_set_status' && call.args.p_status === 'FAILED')).toBe(true);
  });
});
