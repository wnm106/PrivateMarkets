/**
 * Drafting language that lifts one criterion, and checking it.
 *
 * The model is given the criterion and the tier asked for, the field changes the rubric needs
 * (improvementPlan), the agreement's own clauses with the defined terms they lean on, and the
 * best precedents (rankPrecedents). It drafts replacement words in the agreement's own style.
 * The draft is then read back the way the agreement was read (extractionRequest, readAnswer),
 * laid over the agreement's fields and scored. Only the score says whether it reaches the tier.
 */
import { extractionRequest, readAnswer, type AnalysisChunk, type DomainContext, type Extractor } from './extract';
import { DefinitionGraph } from './definitions';
import { valueWords } from './format';
import { tierRank, type FieldChange } from './improve';
import { scoreDocument } from './score';
import type { EbitdaReference, ExtractedField, FieldMap, Framework, Playbook, Tier } from './types';

export interface DraftRequest {
  criterion: { code: string; label: string; pillar: string };
  targetTier: Tier;
  targetLabel: string;
  /** Each tier's label in the rubric, strongest first, so the model knows what the target means. */
  tiers: Array<{ tier: Tier; label: string }>;
  changes: FieldChange[];
  /** The agreement's own words for the criterion, each with a little of the text around it. */
  currentClauses: Array<{ quote: string; context: string; page: number | null; section: string | null }>;
  definitions: string[];
  precedents: Array<{ id: string; kind: string; title: string; source: string; sourceUrl: string | null; tier: Tier; text: string; documentId?: string | null; charStart?: number | null }>;
  /** The agreement's fields when the draft was asked for, to score the draft against. */
  fields: FieldMap;
  ebitda: EbitdaReference;
  scoreBefore: number;
}

export interface DraftAnswer {
  proposedText: string;
  explanation: string;
}

export type Drafter = (input: { system: string; prompt: string }) => Promise<{ answer: DraftAnswer; model: string }>;

const SYSTEM = `You are a finance lawyer acting for the lenders in a private credit deal. You draft replacement or additional language for one provision of a credit agreement so that it gives the lenders the protection described.

Rules:
- Write operative contract language in the agreement's own style, using its defined terms (capitalized) as they appear in its clauses. Do not invent new defined terms unless the provision needs one; if it does, define it in the same text.
- Draft only what the provision needs: a replacement for the clause shown, or a new clause or proviso to add, saying where it goes.
- The precedents are reference points from other agreements. Adapt them; never paste one wholesale, and never quote the precedents as if they were this agreement.
- Meet the protection described exactly: every change listed must be true of your text.
- In explanation, say in two or three sentences what the text changes and where it goes, and which precedent it follows, if any. Do not give legal advice beyond the drafting.`;

export function draftPrompt(request: DraftRequest, documentTitle: string): { system: string; prompt: string } {
  const clauses = request.currentClauses.length
    ? request.currentClauses.map((clause, index) => `[C${index + 1}] ${clause.section ?? 'No heading'}${clause.page ? ` (page ${clause.page})` : ''}\nQuoted: "${clause.quote}"\nAround it:\n${clause.context}`).join('\n\n')
    : 'The reading found no clause for this provision: draft a new one and say where it goes.';
  const precedents = request.precedents.length
    ? request.precedents.map((item, index) => `[R${index + 1}] ${item.title}. ${item.source} (${item.tier.toLowerCase()})\n${item.text}`).join('\n\n')
    : 'None on file.';
  const prompt = [
    `Agreement: ${documentTitle}`,
    `Provision: ${request.criterion.label}. The protection wanted: ${request.targetLabel} (${request.targetTier.toLowerCase()}). The tiers, strongest first: ${request.tiers.map((tier) => `${tier.tier.toLowerCase()}: ${tier.label}`).join('; ')}.`,
    `What must be true of the new text:\n${request.changes.map((change) => `- ${change.label}: from ${change.fromText} to ${change.toText}`).join('\n')}`,
    `The agreement's clauses now:\n${clauses}`,
    request.definitions.length ? `Defined terms these clauses lean on: ${request.definitions.join('; ')}` : null,
    `Precedents:\n${precedents}`,
  ].filter(Boolean).join('\n\n');
  return { system: SYSTEM, prompt };
}

export interface DraftCheck {
  tierReached: Tier;
  reaches: boolean;
  scoreBefore: number;
  scoreAfter: number;
  riskAfter: number;
  /** The fields read back from the drafted words. */
  fields: Array<{ field: string; status: string; value: unknown; note: string | null }>;
}

/** Reads the drafted words back into the criterion's fields, lays them over the agreement's, and scores it. */
export async function checkDraft(input: {
  framework: Framework;
  playbook: Playbook;
  request: DraftRequest;
  proposedText: string;
  documentTitle: string;
  typeName: string;
  extractor: Extractor;
}): Promise<DraftCheck> {
  const { framework, playbook, request, proposedText, extractor } = input;
  const definition = framework.definition;
  const criterion = definition.criteria.find((item) => item.code === request.criterion.code);
  if (!criterion) throw new Error(`The framework has no criterion ${request.criterion.code}.`);
  const fieldDefs = definition.fields.filter((field) => criterion.fields.includes(field.code));
  const chunk: AnalysisChunk = { id: 'draft', seq: 1, kind: 'CLAUSE', text: proposedText, charStart: 0, charEnd: proposedText.length, page: null, path: ['Drafted language'], tags: [] };
  const context: DomainContext = {
    domain: { code: request.criterion.pillar, label: request.criterion.label, description: `The drafted language for ${request.criterion.label}, to be read on its own terms.` },
    fields: fieldDefs,
    passages: [{ ref: 'P1', chunk, score: 1 }],
    definitions: [],
  };
  const graph = new DefinitionGraph([]);
  const extraction = extractionRequest({
    definition, context, documentTitle: `${input.documentTitle}, drafted language`, typeName: input.typeName,
    role: 'AMENDMENT', overlay: true,
    prior: fieldDefs.filter((field) => request.fields[field.code]?.status === 'FOUND').map((field) => ({ code: field.code, words: valueWords(request.fields[field.code].value, field) })),
  });
  const { answer } = await extractor(extraction);
  const read = readAnswer(answer, context, graph, true);
  const fields: FieldMap = { ...request.fields };
  for (const field of read) {
    if (field.status === 'FOUND' || field.status === 'ABSENT') fields[field.fieldCode] = field;
  }
  const after = scoreDocument({ framework, playbook, fields, ebitda: request.ebitda });
  const reached = after.criteria.find((item) => item.code === criterion.code)!;
  return {
    tierReached: reached.tier,
    reaches: tierRank(reached.tier) >= tierRank(request.targetTier),
    scoreBefore: request.scoreBefore,
    scoreAfter: after.score,
    riskAfter: after.riskVariance,
    fields: read.map((field: ExtractedField) => ({ field: field.fieldCode, status: field.status, value: field.value, note: field.note })),
  };
}
