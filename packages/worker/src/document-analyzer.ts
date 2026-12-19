import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod/v4';
import { invokeAgent } from '@tapestrai/mcp-server/src/agent/harness';
import type { Drafter, Extractor, RawAnswer } from '@tapestrai/graphql/src/lib/document-analysis';

/**
 * Claude as the reader of a document into its framework's fields (docs/DOCUMENT_ANALYSIS.md).
 * One call per domain; the prompt and the passages are built by extractionRequest, and the answer
 * is checked by readAnswer, which looks every quote up in the passage it names.
 *
 * The model is DOCUMENT_ANALYSIS_MODEL, or claude-opus-5-5, at medium effort: the answers are
 * scored, so the reading has to follow definitions and carve-outs. When the model declines a
 * request, the API re-runs it on a fallback model.
 */

const Quote = z.object({
  ref: z.string().describe('The reference of the passage or definition quoted: P3, D2.'),
  quote: z.string().describe('The exact words, copied character for character.'),
});

const Field = z.object({
  code: z.string().describe('The field code, as listed.'),
  status: z.enum(['FOUND', 'ABSENT', 'NOT_ADDRESSED', 'UNCLEAR']),
  number: z.number().nullable().describe('For number, usd, bps, pct, multiple, months and days fields.'),
  text: z.string().nullable().describe('For enum (one option code), date (YYYY-MM-DD) and text fields.'),
  boolean: z.boolean().nullable().describe('For boolean fields.'),
  items: z.array(z.string()).nullable().describe('For list fields: option codes.'),
  basket: z.object({
    fixedUsd: z.number().nullable(),
    growerPctEbitda: z.number().nullable(),
    testType: z.enum(['GREATER_OF', 'LESSER_OF', 'FIXED', 'GROWER', 'RATIO', 'UNLIMITED']).nullable(),
    leverageCondition: z.number().nullable(),
    reclassificationAllowed: z.boolean().nullable(),
  }).nullable().describe('For basket fields.'),
  schedule: z.array(z.object({ period: z.string(), value: z.number() })).nullable().describe('For schedule fields.'),
  quotes: z.array(Quote).describe('The words the answer rests on. Empty only for UNCLEAR or NOT_ADDRESSED.'),
  note: z.string().nullable().describe('One sentence a credit analyst must know to read the answer, or null.'),
  confidence: z.number().describe('From 0 to 1.'),
});

const Answer = z.object({ fields: z.array(Field).describe('One entry for every field listed.') });

/** An error every later domain would hit too: the run stops rather than burn calls. */
function fatal(error: unknown): Error {
  const message = error instanceof Anthropic.AuthenticationError
    ? 'The Anthropic key was rejected. Check ANTHROPIC_API_KEY for the worker.'
    : error instanceof Anthropic.PermissionDeniedError
      ? `This Anthropic key cannot use the model. ${(error as Error).message}`
      : error instanceof Anthropic.APIConnectionError ? 'The model could not be reached.' : null;
  if (!message) return error instanceof Error ? error : new Error(String(error));
  return Object.assign(new Error(message), { fatal: true });
}

export interface AnalyzerOptions {
  client?: Anthropic;
  model?: string;
  clientId?: string | null;
  userId?: string | null;
}

export function claudeExtractor(options: AnalyzerOptions = {}): Extractor {
  const client = options.client || new Anthropic();
  const model = options.model || process.env.DOCUMENT_ANALYSIS_MODEL || 'claude-opus-5-5';
  return async (request) => {
    try {
      const { response } = await invokeAgent<{ stop_reason: string | null; parsed_output: z.infer<typeof Answer> | null; model?: string }>({
        provider: 'claude',
        model,
        feature: 'documents',
        activity: 'document.analyze',
        clientId: options.clientId ?? null,
        userId: options.userId ?? null,
        execute: () => client.beta.messages.parse({
          model,
          max_tokens: 32000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: 'medium', format: betaZodOutputFormat(Answer) },
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
        }),
      });
      if (response.stop_reason === 'refusal' || !response.parsed_output) throw new Error(`The model gave no answer for ${request.domain}.`);
      return { answer: response.parsed_output as RawAnswer, model: response.model || model };
    } catch (error) {
      throw fatal(error);
    }
  };
}

const Draft = z.object({
  proposedText: z.string().describe('The operative language: the replacement clause, or the new clause or proviso, ready to paste into the agreement.'),
  explanation: z.string().describe('Two or three sentences: what the text changes, where it goes, and which precedent it follows, if any.'),
});

/** Claude as the drafter of language that lifts one criterion (document.draft). DOCUMENT_DRAFT_MODEL, or claude-opus-5-5, at high effort. */
export function claudeDrafter(options: AnalyzerOptions = {}): Drafter {
  const client = options.client || new Anthropic();
  const model = options.model || process.env.DOCUMENT_DRAFT_MODEL || 'claude-opus-5-5';
  return async ({ system, prompt }) => {
    try {
      const { response } = await invokeAgent<{ stop_reason: string | null; parsed_output: z.infer<typeof Draft> | null; model?: string }>({
        provider: 'claude',
        model,
        feature: 'documents',
        activity: 'document.draft',
        clientId: options.clientId ?? null,
        userId: options.userId ?? null,
        execute: () => client.beta.messages.parse({
          model,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: 'high', format: betaZodOutputFormat(Draft) },
          system,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (response.stop_reason === 'refusal' || !response.parsed_output) throw new Error('The model gave no draft.');
      return { answer: response.parsed_output, model: response.model || model };
    } catch (error) {
      throw fatal(error);
    }
  };
}

export function drafterFromEnv(env: Record<string, string | undefined> = process.env, options: AnalyzerOptions = {}): Drafter | null {
  return (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || '').trim() ? claudeDrafter(options) : null;
}

/** The extractor for this environment, or null when no Anthropic key is set. */
export function extractorFromEnv(env: Record<string, string | undefined> = process.env, options: AnalyzerOptions = {}): Extractor | null {
  return (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || '').trim() ? claudeExtractor(options) : null;
}
