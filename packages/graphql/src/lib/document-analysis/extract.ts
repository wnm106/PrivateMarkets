/**
 * Reading a document into its framework's fields.
 *
 * For each domain of the framework the passages that hold its fields are picked
 * by their words, topics and headings, the definitions they lean on are added
 * (followed three deep), and a model is asked for each field with the passages'
 * own words as evidence. Every quote is then looked up in the passage it names:
 * a quote that is there word for word is a verified citation, with its offsets
 * in the document; one that is not is kept and marked unverified.
 *
 * The model is behind `Extractor`, so this file is pure and tested without one.
 * The worker's Claude extractor is packages/worker/src/document-analyzer.ts.
 */
import { DefinitionGraph, type ResolvedDefinition } from './definitions';
import { valueWords } from './format';
import type {
  Basket, Citation, ExtractedField, FieldStatus, FieldValue, FrameworkDefinition, FrameworkDomain, FrameworkField, ScheduleStep,
} from './types';

export interface AnalysisChunk {
  id: string;
  seq: number;
  kind: string;
  text: string;
  charStart: number;
  charEnd: number;
  page: number | null;
  /** The headings above the passage, outermost first. */
  path: string[];
  tags: string[];
}

export interface DomainContext {
  domain: FrameworkDomain;
  fields: FrameworkField[];
  passages: Array<{ ref: string; chunk: AnalysisChunk; score: number }>;
  definitions: Array<{ ref: string; definition: ResolvedDefinition; chunk: AnalysisChunk | null }>;
}

const words = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"');

function termOf(chunk: AnalysisChunk): string | null {
  const tag = chunk.tags.find((item) => item.startsWith('term:'));
  return tag ? tag.slice(5) : null;
}

export function definitionGraph(chunks: readonly AnalysisChunk[]): DefinitionGraph {
  return new DefinitionGraph(chunks.filter((chunk) => chunk.kind === 'DEFINITION' && termOf(chunk)).map((chunk) => ({ id: chunk.id, term: termOf(chunk)!, text: chunk.text })));
}

/** How strongly a passage bears on a domain: its keywords in the words, more in the headings, and the domain's topics. */
export function passageScore(chunk: AnalysisChunk, keywords: readonly string[], topics: readonly string[]): number {
  const body = words(chunk.text);
  const heading = words(chunk.path.join(' / '));
  let score = 0;
  for (const keyword of keywords) {
    const key = words(keyword);
    if (!key) continue;
    let from = 0;
    let hits = 0;
    while (hits < 5) {
      const at = body.indexOf(key, from);
      if (at < 0) break;
      hits += 1;
      from = at + key.length;
    }
    score += hits * (key.includes(' ') ? 2 : 1);
    if (heading.includes(key)) score += 4;
  }
  const tags = new Set(chunk.tags.map((tag) => tag.toLowerCase()));
  for (const topic of topics) if (tags.has(`topic:${topic.toLowerCase()}`)) score += 3;
  return score;
}

/** The passages and definitions one domain is read from, within a budget of characters. */
export function domainContext(
  definition: FrameworkDefinition,
  domain: FrameworkDomain,
  chunks: readonly AnalysisChunk[],
  graph: DefinitionGraph,
  options: { passageBudget?: number; definitionBudget?: number } = {},
): DomainContext {
  const fields = definition.fields.filter((field) => field.domain === domain.code);
  const keywords = [...new Set([...(domain.keywords ?? []), ...fields.flatMap((field) => field.keywords ?? [])])];
  const passageBudget = options.passageBudget ?? 90000;
  const ranked = chunks
    .filter((chunk) => chunk.kind !== 'DEFINITION' && chunk.kind !== 'FRONT')
    .map((chunk) => ({ chunk, score: passageScore(chunk, keywords, domain.topics ?? []) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.chunk.seq - b.chunk.seq);
  const picked: typeof ranked = [];
  let used = 0;
  for (const item of ranked) {
    if (used + item.chunk.text.length > passageBudget) continue;
    picked.push(item);
    used += item.chunk.text.length;
  }
  // In the order the document has them, so a clause and its subclauses read together.
  picked.sort((a, b) => a.chunk.seq - b.chunk.seq);
  // Definitions the domain is about by name come too: "Excess Cash Flow" itself, not only what a clause cites.
  const definitionChunks = chunks.filter((chunk) => chunk.kind === 'DEFINITION');
  const named = definitionChunks
    .map((chunk) => ({ chunk, score: passageScore({ ...chunk, path: [] }, keywords, []) }))
    .filter((item) => item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((item) => item.chunk.text);
  const resolved = graph.resolve([...picked.map((item) => item.chunk.text), ...named], { depth: 3, budget: options.definitionBudget ?? 30000 });
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  return {
    domain,
    fields,
    passages: picked.map((item, index) => ({ ref: `P${index + 1}`, chunk: item.chunk, score: item.score })),
    definitions: resolved.map((item, index) => ({ ref: `D${index + 1}`, definition: item, chunk: byId.get(item.id) ?? null })),
  };
}

// ---------------------------------------------------------------------------
// What the model is asked, and what it gives back
// ---------------------------------------------------------------------------

export interface ExtractionRequest {
  domain: string;
  system: string;
  prompt: string;
  fieldCodes: string[];
}

/** What the model returns for each field. One shape for every type, so the output schema is fixed. */
export interface RawField {
  code: string;
  status: string;
  number?: number | null;
  text?: string | null;
  boolean?: boolean | null;
  items?: string[] | null;
  basket?: Partial<Basket> | null;
  schedule?: Array<{ period: string; value: number }> | null;
  quotes?: Array<{ ref: string; quote: string }> | null;
  note?: string | null;
  confidence?: number | null;
}

export interface RawAnswer {
  fields: RawField[];
}

export type Extractor = (request: ExtractionRequest) => Promise<{ answer: RawAnswer; model: string }>;

const TYPE_RULES: Record<string, string> = {
  boolean: 'Answer in boolean.',
  number: 'Answer in number.',
  usd: 'Answer in number as whole US dollars (25,000,000 for $25 million).',
  bps: 'Answer in number as basis points (4.50% is 450).',
  pct: 'Answer in number as a percent (25% is 25).',
  multiple: 'Answer in number as turns (5.25x is 5.25).',
  months: 'Answer in number as months (two years is 24).',
  days: 'Answer in number as days.',
  date: 'Answer in text as YYYY-MM-DD.',
  enum: 'Answer in text with exactly one option code.',
  list: 'Answer in items with option codes.',
  text: 'Answer in text, briefly.',
  basket: 'Answer in basket: fixedUsd (whole dollars), growerPctEbitda (percent of EBITDA), testType (GREATER_OF, LESSER_OF, FIXED, GROWER, RATIO or UNLIMITED), leverageCondition (turns, when the basket may be used only at or below a leverage level) and reclassificationAllowed. Leave a part null when the agreement does not give it.',
  schedule: 'Answer in schedule as steps of period (as the agreement names it: "Q4 2026", "Year 2", "> 4.50x") and value (a number in the field\'s unit).',
};

function fieldLines(field: FrameworkField): string {
  const options = field.options?.length
    ? `\n  Options: ${field.options.map((option) => `${option.code} (${option.label}${option.description ? `: ${option.description}` : ''})`).join('; ')}`
    : '';
  return `- ${field.code}: ${field.label} [${field.type}]. ${field.guidance}${options}\n  ${TYPE_RULES[field.type] ?? ''}`;
}

const BASE_SYSTEM = `You read legal agreements for a private credit lender and record what they say in a fixed set of fields.

Rules:
- Read only the passages and definitions given. Each has a reference such as P3 or D2.
- For every field give a status: FOUND when the passages settle it; ABSENT when the agreement plainly has no such provision; UNCLEAR when the words are there but do not settle it, or the passages given do not include it.
- Follow defined terms through the definitions given: a capitalized term means what its definition says, and the definition may change the answer (an add-back cap in the definition of Consolidated EBITDA, a carve-out in Permitted Investments).
- Back every FOUND or ABSENT answer with quotes: the shortest exact words, copied character for character from the passage, with its reference. Do not paraphrase inside a quote or join words from two places.
- Normalize numbers exactly as each field asks. Do not guess a figure the passages do not give.
- In note, say in one sentence anything a credit analyst must know to read the answer: a carve-out, a step-down, a condition.
- confidence is from 0 to 1: how sure you are the answer is right.`;

export interface PriorField {
  code: string;
  words: string;
}

/** The request for one domain. An amendment is told what is in force and asked only for what it changes. */
export function extractionRequest(input: {
  definition: FrameworkDefinition;
  context: DomainContext;
  documentTitle: string;
  typeName: string;
  role: string | null;
  overlay: boolean;
  prior: PriorField[];
}): ExtractionRequest {
  const { definition, context, documentTitle, typeName, role, overlay, prior } = input;
  const system = [definition.instructions, BASE_SYSTEM].filter(Boolean).join('\n\n');
  const passages = context.passages.map(({ ref, chunk }) =>
    `[${ref}] ${chunk.path.length ? chunk.path.join(' > ') : 'No heading'}${chunk.page ? ` (page ${chunk.page})` : ''}\n${chunk.text}`).join('\n\n');
  const definitions = context.definitions.map(({ ref, definition: item }) =>
    `[${ref}] "${item.term}"${item.via.length > 1 ? ` (reached by ${item.via.join(' > ')})` : ''}\n${item.text}`).join('\n\n');
  const overlayWords = overlay
    ? [
      `This document is ${role ? `a ${role.toLowerCase().replace(/_/g, ' ')}` : 'an amendment'} to an agreement already in force. Record only the fields it changes, each with its value as changed (the whole new value, not the difference). Give every field it does not change the status NOT_ADDRESSED, with no value and no quotes.`,
      prior.length ? `What is in force before it:\n${prior.map((item) => `- ${item.code}: ${item.words}`).join('\n')}` : 'What is in force before it is not on file.',
    ].join('\n\n')
    : null;
  const prompt = [
    `Document: ${documentTitle} (${typeName})`,
    `Domain: ${context.domain.label}. ${context.domain.description}`,
    overlayWords,
    `Fields:\n${context.fields.map(fieldLines).join('\n')}`,
    `Passages:\n${passages || 'None of the document\'s passages matched this domain. Mark every field UNCLEAR unless the definitions settle it.'}`,
    definitions ? `Definitions:\n${definitions}` : null,
  ].filter(Boolean).join('\n\n');
  return { domain: context.domain.code, system, prompt, fieldCodes: context.fields.map((field) => field.code) };
}

// ---------------------------------------------------------------------------
// Back from the model
// ---------------------------------------------------------------------------

/** The text squeezed to compare quotes with: one space for any run of white space, straight quotes, lower case. Keeps the index back into the original. */
function squeeze(text: string): { flat: string; at: number[] } {
  let flat = '';
  const at: number[] = [];
  let space = false;
  for (let index = 0; index < text.length; index += 1) {
    let char = text[index];
    if (/\s/.test(char)) {
      if (space || flat.length === 0) continue;
      char = ' ';
      space = true;
    } else {
      space = false;
      if (char === '’' || char === '‘') char = "'";
      else if (char === '“' || char === '”') char = '"';
      else if (char === '–' || char === '—') char = '-';
      char = char.toLowerCase();
    }
    flat += char;
    at.push(index);
  }
  return { flat: flat.trimEnd(), at };
}

/** Where a quote sits in a passage, in the document's offsets. Null when the passage does not hold it. */
export function locateQuote(quote: string, chunk: Pick<AnalysisChunk, 'text' | 'charStart'>): { charStart: number; charEnd: number } | null {
  const wanted = squeeze(quote.replace(/^\W*(\.\.\.|…)\s*|\s*(\.\.\.|…)\W*$/g, '')).flat;
  if (wanted.length < 4) return null;
  const { flat, at } = squeeze(chunk.text);
  const found = flat.indexOf(wanted);
  if (found < 0) return null;
  return { charStart: chunk.charStart + at[found], charEnd: chunk.charStart + at[found + wanted.length - 1] + 1 };
}

const STATUSES: FieldStatus[] = ['FOUND', 'ABSENT', 'NOT_ADDRESSED', 'UNCLEAR'];
const BASKET_TESTS = new Set(['GREATER_OF', 'LESSER_OF', 'FIXED', 'GROWER', 'RATIO', 'UNLIMITED']);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The model's answer for one field, in the field's own type. Null with a reason when it does not fit. */
export function normalizeValue(raw: RawField, field: FrameworkField): { value: FieldValue; problem: string | null } {
  switch (field.type) {
    case 'boolean':
      return typeof raw.boolean === 'boolean' ? { value: raw.boolean, problem: null } : { value: null, problem: 'No yes or no was given.' };
    case 'number': case 'usd': case 'bps': case 'pct': case 'multiple': case 'months': case 'days': {
      const value = finite(raw.number);
      return value === null ? { value: null, problem: 'No figure was given.' } : { value, problem: null };
    }
    case 'date': {
      const text = (raw.text ?? '').trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? { value: text, problem: null } : { value: null, problem: `"${text}" is not a date.` };
    }
    case 'enum': {
      const text = (raw.text ?? '').trim().toUpperCase();
      return field.options?.some((option) => option.code === text) ? { value: text, problem: null } : { value: null, problem: `"${raw.text ?? ''}" is not one of the options.` };
    }
    case 'list': {
      const codes = new Set(field.options?.map((option) => option.code));
      const items = (raw.items ?? []).map((item) => String(item).trim().toUpperCase()).filter((item) => codes.has(item));
      return items.length ? { value: [...new Set(items)], problem: null } : { value: null, problem: 'None of the items is an option.' };
    }
    case 'text': {
      const text = (raw.text ?? '').trim();
      return text ? { value: text.slice(0, 2000), problem: null } : { value: null, problem: 'No text was given.' };
    }
    case 'basket': {
      const basket = raw.basket ?? null;
      if (!basket) return { value: null, problem: 'No basket was given.' };
      const value: Basket = {
        fixedUsd: finite(basket.fixedUsd),
        growerPctEbitda: finite(basket.growerPctEbitda),
        testType: typeof basket.testType === 'string' && BASKET_TESTS.has(basket.testType) ? basket.testType : null,
        leverageCondition: finite(basket.leverageCondition),
        reclassificationAllowed: typeof basket.reclassificationAllowed === 'boolean' ? basket.reclassificationAllowed : null,
      };
      const sized = value.fixedUsd !== null || value.growerPctEbitda !== null || value.testType === 'UNLIMITED' || value.testType === 'RATIO';
      return sized ? { value, problem: null } : { value: null, problem: 'The basket has no size.' };
    }
    case 'schedule': {
      const steps: ScheduleStep[] = (raw.schedule ?? [])
        .filter((step) => step && typeof step.period === 'string' && finite(step.value) !== null)
        .map((step) => ({ period: step.period.trim().slice(0, 80), value: step.value }));
      return steps.length ? { value: steps, problem: null } : { value: null, problem: 'No steps were given.' };
    }
    default:
      return { value: null, problem: `The type ${field.type} is not read.` };
  }
}

/**
 * The fields of one domain from the model's answer. A field the answer leaves out is UNCLEAR (or
 * NOT_ADDRESSED on an amendment). A FOUND answer whose value does not fit its type is UNCLEAR, with why.
 */
export function readAnswer(answer: RawAnswer, context: DomainContext, graph: DefinitionGraph, overlay: boolean): ExtractedField[] {
  const byRef = new Map<string, AnalysisChunk>();
  for (const passage of context.passages) byRef.set(passage.ref, passage.chunk);
  for (const item of context.definitions) if (item.chunk) byRef.set(item.ref, item.chunk);
  const byId = new Map([...byRef.values()].map((chunk) => [chunk.id, chunk]));
  const given = new Map(answer.fields.filter((field) => field && typeof field.code === 'string').map((field) => [field.code, field]));

  return context.fields.map((field) => {
    const raw = given.get(field.code);
    if (!raw) {
      return {
        fieldCode: field.code, status: overlay ? 'NOT_ADDRESSED' : 'UNCLEAR', value: null, note: overlay ? null : 'The reading gave no answer for this field.',
        confidence: null, citations: [], definitions: [], source: 'MODEL',
      } satisfies ExtractedField;
    }
    let status: FieldStatus = STATUSES.includes(raw.status as FieldStatus) ? raw.status as FieldStatus : 'UNCLEAR';
    let value: FieldValue = null;
    let note = (raw.note ?? '').trim() || null;
    if (status === 'FOUND') {
      const normalized = normalizeValue(raw, field);
      value = normalized.value;
      if (normalized.problem) {
        status = 'UNCLEAR';
        note = [note, `Read as found, but: ${normalized.problem}`].filter(Boolean).join(' ');
      }
    }
    const citations: Citation[] = status === 'NOT_ADDRESSED' ? [] : (raw.quotes ?? []).slice(0, 4).map((quote) => {
      const chunk = byRef.get(String(quote.ref || '').trim().toUpperCase()) ?? null;
      const place = chunk ? locateQuote(String(quote.quote || ''), chunk) : null;
      return {
        chunkId: chunk?.id ?? null,
        charStart: place?.charStart ?? chunk?.charStart ?? null,
        charEnd: place?.charEnd ?? chunk?.charEnd ?? null,
        page: chunk?.page ?? null,
        section: chunk ? (chunk.path[chunk.path.length - 1] ?? null) : null,
        quote: String(quote.quote || '').slice(0, 1500),
        verified: place !== null,
      };
    });
    // The definitions the cited passages lean on, as chains.
    const cited = citations.map((citation) => (citation.chunkId ? byId.get(citation.chunkId) : undefined)).filter((chunk): chunk is AnalysisChunk => !!chunk);
    const chains = new Set<string>();
    for (const chunk of cited) {
      for (const term of graph.termsIn(chunk.text).slice(0, 6)) {
        const fromTerm = graph.chainsFrom(term, 3);
        if (fromTerm.length) fromTerm.slice(0, 3).forEach((chain) => chains.add(chain));
        else chains.add(term);
      }
    }
    const confidence = finite(raw.confidence);
    return {
      fieldCode: field.code,
      status,
      value: status === 'FOUND' ? value : null,
      note,
      confidence: confidence === null ? null : Math.max(0, Math.min(1, confidence)),
      citations,
      definitions: [...chains].slice(0, 12),
      source: 'MODEL',
    } satisfies ExtractedField;
  });
}

/** What is in force before an amendment, as the model is told it. */
export function priorWords(definition: FrameworkDefinition, fields: Record<string, ExtractedField>): PriorField[] {
  return definition.fields
    .filter((field) => fields[field.code]?.status === 'FOUND' || fields[field.code]?.status === 'ABSENT')
    .map((field) => ({ code: field.code, words: fields[field.code].status === 'ABSENT' ? 'none in the agreement' : valueWords(fields[field.code].value, field) }));
}
