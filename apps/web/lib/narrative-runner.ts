/**
 * Server-side narrative section runner (Gemini).
 *
 * One call composes one section (or one batch of a batched section):
 *   1. evidence   declared queries at every comparison date, measures, screens, scenarios
 *   2. research   dated web notes, only when the narrative allows external search
 *   3. gather     a bounded loop of read-only tools to fill what the evidence lacks
 *   4. compose    typed blocks as JSON
 *   5. verify     every figure traced to evidence, tool results, prior sections, or the brief
 *
 * Splitting a report into section requests keeps each request short, makes progress
 * visible, and lets one failing section leave the rest intact.
 */
import {
  figureCheckSystemPrompt,
  fixSystemPrompt,
  fixUserPrompt,
  normalizeChecks,
  normalizeEdits,
  normalizeReview,
  reviewSystemPrompt,
  reviewUserPrompt,
  type FigureCheck,
  type ReviewEdit,
  type ReviewIssue,
  type ReviewSectionInput,
  type RunReview,
} from '@tapestrai/graphql/src/lib/narrative-review';
import { ToolRegistry } from '@tapestrai/mcp-server/src/lib/tool-registry';
import { registerDomainTools } from '@tapestrai/mcp-server/src/tools/domain-tools';
import { registerLineageTools } from '@tapestrai/mcp-server/src/tools/lineage-tools';
import { registerDQTools } from '@tapestrai/mcp-server/src/tools/dq-tools';
import { registerComplianceTools } from '@tapestrai/mcp-server/src/tools/compliance-tools';
import { registerReportingTools } from '@tapestrai/mcp-server/src/tools/reporting-tools';
import { registerQueryTools } from '@tapestrai/mcp-server/src/tools/query-data';
import { registerSurfaceTools } from '@tapestrai/mcp-server/src/tools/surface-tools';
import { registerBorrowerTools } from '@tapestrai/mcp-server/src/tools/borrower-tools';
import { registerFinancialPackageTools } from '@tapestrai/mcp-server/src/tools/financial-package-tools';
import { NARRATIVE_AGENT_TOOLS, registerNarrativeTools } from '@tapestrai/mcp-server/src/tools/narrative-tools';
import {
  compactEvidence,
  researchQueries,
  runSectionData,
  type SectionEvidence,
} from '@tapestrai/graphql/src/lib/narrative-engine';
import { invokeAgent } from '@tapestrai/mcp-server/src/agent/harness';
import { geminiAnswerText } from '@tapestrai/mcp-server/src/agent/usage';
import {
  narrativeSystemPrompt,
  collapseGapColumns,
  normalizeBlocks,
  sectionUserPrompt,
  splitBatches,
  verifyBlocks,
  type NarrativeBlock,
  type NarrativeSection,
  type NarrativeSpec,
  type Verification,
} from '@tapestrai/graphql/src/lib/narrative-spec';

/** Read when used, not at import: the worker loads its .env after its imports. */
const geminiApiKey = (): string =>
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_AI_API_KEY ||
  process.env.NEXT_PUBLIC_GEMINI_API_KEY ||
  '';
export const DEFAULT_NARRATIVE_MODEL = 'gemini-3.8-flash';
export const hasModelKey = () => !!geminiApiKey();

const MAX_AGENT_ROUNDS = 14;
/** One model call may not hang a section. */
const MODEL_TIMEOUT_MS = 120_000;
/**
 * The review's judge reads the whole report with full reasoning in one call; on a ten-section report
 * that passes two minutes. It still fits inside the run route's five-minute limit.
 */
const REVIEW_TIMEOUT_MS = 240_000;
/** The tool loop stops asking for more once it has run this long, and the section is composed from what it has. */
const GATHER_BUDGET_MS = 150_000;

function log(label: string, since: number, extra = ''): void {
  console.log(`[narrative] ${label} ${Math.round(performance.now() - since)}ms${extra ? ` ${extra}` : ''}`);
}
const TOOL_RESULT_CHARS = 20000;
/** Evidence tools (queries, analysis, compliance) may return this much in total before the loop is told to stop. */
const EVIDENCE_BUDGET_CHARS = 120000;
/**
 * Discovery tools only tell the model where fields live. Their output is large and is not evidence,
 * so it neither counts against the evidence budget nor is carried into composition.
 */
const DISCOVERY_TOOLS = new Set([
  'get_model_map', 'get_template_metadata', 'get_attribute_metadata', 'search_attributes',
  'list_domain_types', 'get_relationship_types', 'find_sample_entities',
]);
/** Discovery calls stop being useful after this many; the model must query. */
const MAX_DISCOVERY_CALLS = 8;
/** Gathering and fact-based writing do not need long deliberation; synthesis sections keep the model's default. */
const FAST_THINKING = { thinkingConfig: { thinkingLevel: 'low' } };

let registry: ToolRegistry | null = null;
/** The read-only tool set a section may call. Built once; each call runs as the caller. */
function agentRegistry(): ToolRegistry {
  if (registry) return registry;
  // The registry holds no client: every call passes the caller's client.
  const r = new ToolRegistry();
  registerDomainTools(r);
  registerLineageTools(r);
  registerDQTools(r);
  registerComplianceTools(r);
  registerReportingTools(r);
  registerQueryTools(r);
  registerNarrativeTools(r);
  // Registering the surface tools also loads every readable surface (the deal page's reader among them),
  // which a section's surface evidence reads.
  registerSurfaceTools(r);
  registerBorrowerTools(r);
  // A borrower's financial review and the extraction maps that read its files.
  registerFinancialPackageTools(r);
  registry = r;
  return r;
}

async function gemini(model: string, body: Record<string, unknown>, activity: string, timeoutMs = MODEL_TIMEOUT_MS): Promise<any> {
  const { response } = await invokeAgent({
    provider: 'gemini',
    model,
    feature: 'narrative',
    activity,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

const textOf = (data: any): string => geminiAnswerText(data);

function clampJson(value: unknown, max: number): unknown {
  const s = JSON.stringify(value);
  return s.length <= max ? value : { truncated: true, preview: s.slice(0, max) };
}

// ---------------------------------------------------------------------------
// Research (grounded web search)
// ---------------------------------------------------------------------------

export interface ResearchResult {
  queries: string[];
  notes: string;
  sources: Array<{ title: string; url?: string }>;
}

async function researchWeb(model: string, queries: string[], maxSources: number): Promise<ResearchResult> {
  const prompt = [
    'Search the web and report dated findings on the topics below.',
    'For every item give: a one-line headline, the publisher, the publication date (YYYY-MM-DD, or month and year if that is all there is), and the fact it supports.',
    'Leave out anything you cannot attribute to a dated source. Do not speculate, and do not state a number that is not in a source.',
    `Report at most ${maxSources} items, most recent and most relevant first.`,
    '',
    ...queries.map((q, i) => `${i + 1}. ${q}`),
  ].join('\n');
  const data = await gemini(model, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
  }, 'narrative.research');
  const chunks: any[] = data?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const sources = chunks.flatMap((c) => {
    const url = c?.web?.uri as string | undefined;
    const title = (c?.web?.title as string | undefined) ?? url ?? '';
    if (!url || seen.has(url)) return [];
    seen.add(url);
    return [{ title, url }];
  }).slice(0, Math.max(maxSources, 1) * 2);
  return { queries, notes: textOf(data), sources };
}

// ---------------------------------------------------------------------------
// Gather (bounded tool loop)
// ---------------------------------------------------------------------------

interface Gathered {
  findings: string;
  toolResults: Array<{ tool: string; args: unknown; result: unknown }>;
  /** Warnings the tools raised (for example records that share a name). Kept with the section so a reviewer sees them. */
  warnings: string[];
}

async function gatherWithTools(args: {
  model: string;
  section: NarrativeSection;
  compact: Record<string, unknown>;
  params: Record<string, unknown>;
  asOfDate: string;
  entityCode?: string;
  toolSupabase: any;
  maxRounds: number;
  /** What an earlier group of this section already worked out (field codes, paths). Reuse it, do not rediscover. */
  reuse?: string;
}): Promise<Gathered> {
  const { section } = args;
  const system = [
    'You are gathering extra evidence for one section of a report. You do not write the report.',
    'Read the section brief and the evidence already supplied, then call tools to fill what is missing. Find fields with get_model_map and get_data_coverage; never guess a code. Do arithmetic and apply thresholds with analyze_rows, not in your head. Use compare_asof for movement over time and the compliance tools for limit status.',
    'Stop when you have what the section needs or the data is not there. Then reply with a plain list of findings: each with the exact figure, the as-of date, and the tool it came from, plus a list of what you looked for and could not find.',
    `The report as-of date is ${args.asOfDate}.${args.entityCode ? ` The record is ${args.entityCode}; use it as entityCode for CONTEXT queries.` : ''}`,
  ].join('\n');
  const brief = [
    `# Section: ${section.title}`,
    section.purpose ? `Key question: ${section.purpose}` : '',
    `# Instructions\n${section.instructions}`,
    `# Inputs\n${JSON.stringify(args.params)}`,
    args.reuse
      ? `# Already worked out for an earlier group in this section\nReuse these field codes, relationship paths and approaches. Do not rediscover them; go straight to retrieving data for the rows in the evidence below.\n${args.reuse.slice(0, 6000)}`
      : '',
    `# Evidence already gathered\n${JSON.stringify(clampJson(args.compact, 30000))}`,
  ].filter(Boolean).join('\n\n');
  return toolLoop({
    model: args.model, system, brief, maxRounds: args.maxRounds, toolSupabase: args.toolSupabase,
    label: `gather ${section.key}`, activity: 'narrative.gather',
  });
}

/**
 * A bounded loop of read-only tool calls, run as the caller. It ends when the model stops calling tools
 * (its last text is the findings), when the rounds or the time budget run out, or when the evidence
 * budget is used. Section gathering and the reviewer's figure checks both run in it.
 */
async function toolLoop(args: {
  model: string;
  system: string;
  brief: string;
  maxRounds: number;
  toolSupabase: any;
  /** For the log: which loop this is. */
  label: string;
  activity: string;
  /** Asked, without tools, when the loop ends still calling tools, so it reports what it has. */
  closing?: string;
  /** The closing answer is JSON. */
  json?: boolean;
}): Promise<Gathered> {
  const { system, brief } = args;
  const reg = agentRegistry();
  const tools = reg.listToolsForGemini('analyst').filter((t) => NARRATIVE_AGENT_TOOLS.has(t.name));
  const contents: any[] = [{ role: 'user', parts: [{ text: brief }] }];
  const toolResults: Gathered['toolResults'] = [];
  const cache = new Map<string, string>();
  let evidenceChars = 0;
  let discoveryCalls = 0;
  let findings = '';
  const warnings = new Set<string>();
  const started = performance.now();

  for (let round = 0; round < Math.min(args.maxRounds, MAX_AGENT_ROUNDS); round++) {
    if (performance.now() - started > GATHER_BUDGET_MS) {
      log(`${args.label} budget reached, stopping with what it has`, started);
      break;
    }
    const roundStart = performance.now();
    const data = await gemini(args.model, {
      contents,
      systemInstruction: { parts: [{ text: system }] },
      tools: [{ functionDeclarations: tools }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: { temperature: 0.2, maxOutputTokens: 4096, ...FAST_THINKING },
    }, args.activity);
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);
    log(`${args.label} round ${round + 1} model`, roundStart, calls.length ? `calls=${calls.map((c) => c.functionCall.name).join(',')}` : 'final');
    if (!calls.length) { findings = textOf(data); break; }

    const responses: any[] = [];
    for (const call of calls) {
      const { name, args: callArgs } = call.functionCall as { name: string; args?: Record<string, unknown> };
      const key = `${name}:${JSON.stringify(callArgs ?? {})}`;
      let payload: Record<string, unknown>;
      if (!NARRATIVE_AGENT_TOOLS.has(name)) {
        payload = { error: `${name} is not available in a narrative section.` };
      } else if (cache.has(key)) {
        payload = { error: 'Already retrieved this exact result. Use a different call or give your findings.' };
      } else if (DISCOVERY_TOOLS.has(name) && discoveryCalls >= MAX_DISCOVERY_CALLS) {
        payload = { error: 'You have enough discovery. Run query_data or analyze_rows with the codes you found, or give your findings.' };
      } else if (!DISCOVERY_TOOLS.has(name) && evidenceChars > EVIDENCE_BUDGET_CHARS) {
        payload = { error: 'Evidence budget used. Give your findings now.' };
      } else {
        const toolStart = performance.now();
        try {
          const value = await reg.executeTool(name, callArgs ?? {}, args.toolSupabase);
          log(`${args.label} tool ${name}`, toolStart);
          const clamped = clampJson(value, TOOL_RESULT_CHARS);
          cache.set(key, '1');
          const raised = (value as { warnings?: unknown })?.warnings;
          if (Array.isArray(raised)) for (const w of raised) warnings.add(String(w));
          if (DISCOVERY_TOOLS.has(name)) discoveryCalls++;
          else {
            evidenceChars += JSON.stringify(clamped).length;
            toolResults.push({ tool: name, args: callArgs ?? {}, result: clamped });
          }
          payload = (clamped && typeof clamped === 'object' && !Array.isArray(clamped) ? clamped : { result: clamped }) as Record<string, unknown>;
        } catch (e: any) {
          log(`${args.label} tool ${name} FAILED`, toolStart, String(e?.message || e).slice(0, 160));
          cache.set(key, '1');
          payload = { error: `${e?.message || String(e)}. Do not repeat this call.` };
        }
      }
      responses.push({ functionResponse: { name, response: payload } });
    }
    contents.push({ role: data.candidates[0].content?.role || 'model', parts: calls });
    contents.push({ role: 'user', parts: responses });
  }
  // Out of rounds or time while still calling tools: ask once, without tools, for what it has.
  if (!findings && args.closing && contents.length > 1) {
    contents.push({ role: 'user', parts: [{ text: args.closing }] });
    const data = await gemini(args.model, {
      contents,
      systemInstruction: { parts: [{ text: system }] },
      generationConfig: { temperature: 0.1, maxOutputTokens: 8000, ...FAST_THINKING, ...(args.json ? { responseMimeType: 'application/json' } : {}) },
    }, args.activity);
    findings = textOf(data);
  }
  return { findings, toolResults, warnings: [...warnings] };
}

// ---------------------------------------------------------------------------
// Compose
// ---------------------------------------------------------------------------

async function compose(args: {
  model: string;
  spec: NarrativeSpec;
  section: NarrativeSection;
  params: Record<string, unknown>;
  asOfDate: string;
  evidence: unknown;
  prior: Array<{ key: string; title: string; markdown: string }>;
  research: ResearchResult | null;
  batchLabel?: string;
  mustCover?: string[];
  reviewNotes?: string;
}): Promise<NarrativeBlock[]> {
  const body = {
    systemInstruction: { parts: [{ text: narrativeSystemPrompt(args.spec) }] },
    contents: [{
      role: 'user',
      parts: [{
        text: sectionUserPrompt({
          section: args.section, params: args.params, asOfDate: args.asOfDate, evidence: args.evidence,
          prior: args.prior, research: args.research, batchLabel: args.batchLabel, mustCover: args.mustCover,
          reviewNotes: args.reviewNotes,
        }),
      }],
    }],
    generationConfig: {
      temperature: 0.2, maxOutputTokens: 16000, responseMimeType: 'application/json',
      // A section written from its own evidence is mostly transcription; a synthesis of other sections keeps full reasoning.
      ...(args.section.dependsOn?.length ? {} : FAST_THINKING),
    },
  };
  let lastError = 'The model returned no usable blocks.';
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = await gemini(args.model, body, 'narrative.compose');
    try {
      const blocks = normalizeBlocks(JSON.parse(textOf(data)));
      if (blocks.length) return blocks;
    } catch {
      lastError = 'The model returned output that could not be parsed.';
    }
  }
  throw new Error(lastError);
}

// ---------------------------------------------------------------------------
// Consistency review
// ---------------------------------------------------------------------------

/**
 * A second reader checks the finished report against its own evidence. It is given each section's text,
 * its data notes, and what its tool gathering found, and must quote the exact words of anything it
 * flags; issues whose quote is not in the report are discarded.
 */
export async function reviewRun(args: {
  model?: string | null;
  sections: ReviewSectionInput[];
  /** The narrative's voice and review settings. Without them the review checks facts only, as before. */
  spec?: Pick<NarrativeSpec, 'persona' | 'audience' | 'rules' | 'review'>;
  /** For an agentic review: the record and date the figures are checked at, and the caller's client to check them with. */
  asOfDate?: string | null;
  entityCode?: string | null;
  toolSupabase?: any;
  /**
   * A confirming review after corrections: the figures were checked against the data in the first review,
   * so they are not checked again. Checks marked corrected are not put to the judge.
   */
  reuseChecks?: FigureCheck[];
}): Promise<RunReview> {
  if (!geminiApiKey()) throw new Error('Gemini API key not configured');
  const model = args.model || DEFAULT_NARRATIVE_MODEL;
  const t0 = performance.now();
  const settings = args.spec?.review ?? {};
  const language = !!settings.language;

  // 1. Agentic: check the figures the report leans on against the data before judging it.
  let checks: FigureCheck[] | undefined = args.reuseChecks;
  if (!checks && settings.agentic && args.toolSupabase && args.asOfDate) {
    try {
      const looped = await toolLoop({
        model,
        system: figureCheckSystemPrompt({ asOfDate: args.asOfDate, entityCode: args.entityCode }),
        brief: reviewUserPrompt(args.sections),
        maxRounds: settings.maxRounds ?? 8,
        toolSupabase: args.toolSupabase,
        label: 'review checks',
        activity: 'narrative.review',
        closing: 'Stop calling tools. Reply now with ONLY the JSON of the checks you have made.',
        json: true,
      });
      checks = normalizeChecks(parseJsonLoose(looped.findings), args.sections.map((s) => s.key));
      log('review checks', t0, `checks=${checks.length} differs=${checks.filter((c) => c.verdict === 'differs').length}`);
    } catch (e: any) {
      // A failed check leaves the review to run on the report's own evidence, and says so.
      log('review checks FAILED', t0, String(e?.message || e).slice(0, 160));
      checks = [];
    }
  }

  // 2. Judge: facts, consistency and, when asked, the writing.
  const judge = (extra?: string) => gemini(model, {
    systemInstruction: {
      parts: [{
        text: reviewSystemPrompt({
          voice: args.spec ? { persona: args.spec.persona, audience: args.spec.audience, rules: args.spec.rules } : undefined,
          language,
          checks,
        }),
      }],
    },
    contents: [{ role: 'user', parts: [{ text: reviewUserPrompt(args.sections) + (extra ? `\n\n${extra}` : '') }] }],
    // Full reasoning: this is the step that has to notice what the writers did not. Reasoning counts against
    // the output limit, so a long report needs room or the JSON is cut off part way.
    generationConfig: { temperature: 0.1, maxOutputTokens: 32000, responseMimeType: 'application/json' },
  }, 'narrative.review', REVIEW_TIMEOUT_MS);
  // An answer cut off before its issue list is not "no issues": it is unreadable.
  const usable = (value: unknown) => (value && Array.isArray((value as { issues?: unknown }).issues) ? value : null);
  let parsed = usable(parseJsonLoose(textOf(await judge())));
  if (parsed === null) {
    log('review unreadable, asking again', t0);
    parsed = usable(parseJsonLoose(textOf(await judge('Your last answer could not be read. Reply with ONLY the JSON object, at most 20 issues, each problem and suggestion one sentence.'))));
  }
  if (parsed === null) throw new Error('The reviewer returned output that could not be read. Try again.');
  const { issues, discarded } = normalizeReview(parsed, args.sections);
  log('review', t0, `issues=${issues.length} discarded=${discarded}`);
  return {
    issues, discarded, reviewedAt: new Date().toISOString(), model, sectionsReviewed: args.sections.length, source: 'APP',
    ...(checks ? { checks } : {}),
    ...(language ? { language } : {}),
  };
}

/**
 * The editor: proposes exact replacements for the issues a review flagged, so the report can be corrected
 * before it is finished. One model call, no tools: the evidence it may use is in the issues (what the data
 * showed) and the report itself. The caller applies only edits that keep to that evidence (applyEdits).
 */
export async function fixRun(args: {
  model?: string | null;
  sections: ReviewSectionInput[];
  issues: ReviewIssue[];
  spec?: Pick<NarrativeSpec, 'persona' | 'audience' | 'rules'>;
}): Promise<{ edits: ReviewEdit[]; skipped: Array<{ issue: number; reason: string }> }> {
  if (!geminiApiKey()) throw new Error('Gemini API key not configured');
  const model = args.model || DEFAULT_NARRATIVE_MODEL;
  const t0 = performance.now();
  const response = await gemini(model, {
    systemInstruction: { parts: [{ text: fixSystemPrompt(args.spec ? { persona: args.spec.persona, audience: args.spec.audience, rules: args.spec.rules } : undefined) }] },
    contents: [{ role: 'user', parts: [{ text: fixUserPrompt(args.sections, args.issues) }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 16000, responseMimeType: 'application/json', ...FAST_THINKING },
  }, 'narrative.fix');
  const parsed = normalizeEdits(parseJsonLoose(textOf(response)), args.issues.length);
  log('fix', t0, `edits=${parsed.edits.length} skipped=${parsed.skipped.length}`);
  return parsed;
}

/** JSON from a model reply, allowing a fenced block or text around it. Null when there is none. */
function parseJsonLoose(text: string): unknown {
  const t = (text ?? '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* fall through */ }
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* fall through */ } }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(t.slice(start, end + 1)); } catch { /* fall through */ } }
  // Cut off part way (the output limit): keep every item that closed, then close the list and the object.
  if (start >= 0) {
    for (let cut = t.lastIndexOf('}'); cut > start; cut = t.lastIndexOf('}', cut - 1)) {
      for (const tail of [']}', ']}]}', '}']) {
        try { return JSON.parse(t.slice(start, cut + 1) + tail); } catch { /* try a shorter cut */ }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// One section (or one batch of it)
// ---------------------------------------------------------------------------

const SUBJECT_COLUMNS = ['iss.entity_name', 'issuer', 'borrower', 'company', 'entity_name'];

/** The names of the rows in a batch, in order. */
function subjectNames(rows: Array<Record<string, any>>): string[] {
  return rows
    .map((r) => SUBJECT_COLUMNS.map((c) => r[c]).find((v) => typeof v === 'string' && v.trim()))
    .filter((v): v is string => !!v);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
}

/** Names that appear in no table or scorecard first column and nowhere in the prose. */
function missingSubjects(blocks: NarrativeBlock[], names: string[]): string[] {
  const firstCells = new Set<string>();
  let prose = '';
  for (const b of blocks) {
    if (b.type === 'table' || b.type === 'scorecard') b.rows.forEach((r) => firstCells.add(String(r[0] ?? '').trim().toLowerCase()));
    else if (b.type === 'markdown') prose += ` ${b.text.toLowerCase()}`;
  }
  const hasTable = blocks.some((b) => b.type === 'table' || b.type === 'scorecard');
  return names.filter((n) => {
    const key = n.trim().toLowerCase();
    // A trailing digit run must match whole: "Issuer 1" is not "Issuer 10".
    const inProse = new RegExp(`${escapeRegExp(key)}(?!\\d)`).test(prose);
    return hasTable ? !firstCells.has(key) : !inProse;
  });
}

export interface SectionOutcome {
  blocks: NarrativeBlock[];
  /** Compact evidence kept with the section so a reader can see what the figures came from. */
  evidence: Record<string, unknown>;
  research: { queries: string[]; sources: Array<{ title: string; url?: string }>; notes?: string };
  notes: string[];
  verification: Verification;
  batch?: { index: number; count: number };
  toolCalls: number;
}

export async function executeSection(args: {
  supabase: any;
  spec: NarrativeSpec & { model?: string | null };
  section: NarrativeSection;
  entityId?: string | null;
  entityCode?: string | null;
  asOfDate: string;
  params: Record<string, unknown>;
  prior: Array<{ key: string; title: string; markdown: string }>;
  batchIndex?: number;
  /** Findings from the first group of a batched section, so later groups skip rediscovery. */
  reuseFindings?: string;
  /** Problems a reviewer found in an earlier version of this section, to be fixed in this one. */
  reviewNotes?: string;
}): Promise<SectionOutcome> {
  if (!geminiApiKey()) throw new Error('Gemini API key not configured');
  const { spec, section, supabase } = args;
  const model = spec.model || DEFAULT_NARRATIVE_MODEL;
  const t0 = performance.now();

  const evidence: SectionEvidence = await runSectionData(supabase, spec, section, {
    entityId: args.entityId, entityCode: args.entityCode, asOfDate: args.asOfDate, params: args.params,
  });

  let batchRows: Record<string, any>[] | undefined;
  let batch: SectionOutcome['batch'];
  if (section.batch) {
    const all = evidence.datasets[section.batch.query]?.rows ?? [];
    const groups = splitBatches(all, section.batch.size);
    if (!groups.length) throw new Error(`The data set "${section.batch.query}" has no rows, so there is nothing to review.`);
    const index = Math.max(0, args.batchIndex ?? 0);
    if (index >= groups.length) throw new Error(`Batch ${index} is past the last batch (${groups.length - 1}).`);
    batchRows = groups[index];
    batch = { index, count: groups.length };
  }

  log(`section ${section.key} evidence`, t0, `datasets=${Object.keys(evidence.datasets).length} notes=${evidence.notes.length}`);
  const compact = compactEvidence(evidence, 120, batchRows && section.batch ? { query: section.batch.query, rows: batchRows } : undefined);
  const notes = [...evidence.notes];

  let research: ResearchResult | null = null;
  const queries = spec.allowExternalSearch ? researchQueries(section, evidence, batchRows) : [];
  if (queries.length) {
    try {
      research = await researchWeb(model, queries, section.research?.maxSources ?? 8);
    } catch (e: any) {
      notes.push(`Web research failed (${e?.message || e}). Sentiment and news were not researched for this section.`);
    }
  } else if (section.research && !spec.allowExternalSearch) {
    notes.push('External search is not enabled for this narrative, so news and sentiment were not researched.');
  }

  let gathered: Gathered = { findings: '', toolResults: [], warnings: [] };
  if (section.agentic?.enabled) {
    try {
      gathered = await gatherWithTools({
        model, section, compact, params: args.params, asOfDate: args.asOfDate,
        entityCode: evidence.entity?.entityCode ?? args.entityCode ?? undefined,
        toolSupabase: supabase, maxRounds: args.reuseFindings ? Math.min(section.agentic.maxRounds ?? 8, 6) : section.agentic.maxRounds ?? 8,
        reuse: args.reuseFindings,
      });
    } catch (e: any) {
      notes.push(`Tool gathering stopped early (${e?.message || e}). The section was written from the evidence above only.`);
    }
  }

  log(`section ${section.key} gathered`, t0, `toolResults=${gathered.toolResults.length}`);
  notes.push(...gathered.warnings.map((w) => `Tool warning: ${w}`));
  const evidenceForModel = {
    ...compact,
    ...(gathered.toolResults.length ? { toolResults: gathered.toolResults } : {}),
    ...(gathered.findings ? { toolFindings: gathered.findings } : {}),
  };
  const composeArgs = {
    model, spec, section, params: args.params, asOfDate: args.asOfDate, evidence: evidenceForModel,
    prior: args.prior, research, batchLabel: batch ? `group ${batch.index + 1} of ${batch.count}` : undefined,
    reviewNotes: args.reviewNotes,
  };
  let blocks = await compose(composeArgs);

  // A review of a list must cover the whole list. If rows were skipped, ask once more with the names.
  const subjects = batchRows ? subjectNames(batchRows) : [];
  if (subjects.length) {
    const missing = missingSubjects(blocks, subjects);
    if (missing.length) {
      log(`section ${section.key} missing ${missing.length} of ${subjects.length}, retrying`, t0);
      try {
        const retry = await compose({ ...composeArgs, mustCover: subjects });
        if (missingSubjects(retry, subjects).length < missing.length) blocks = retry;
      } catch (e: any) {
        notes.push(`A retry to cover every row failed (${e?.message || e}).`);
      }
      const still = missingSubjects(blocks, subjects);
      if (still.length) notes.push(`Not covered in this group: ${still.join('; ')}.`);
    }
  }
  // Batches are merged later, so only a section that is not batched can drop empty columns here.
  if (!batch) blocks = collapseGapColumns(blocks);

  log(`section ${section.key} composed`, t0, `blocks=${blocks.length}`);
  const allowed = [
    section.instructions, section.purpose ?? '', ...section.blocks.map((b) => b.guidance ?? ''),
    ...(spec.rules ?? []), JSON.stringify(args.params), args.asOfDate,
  ];
  const verification = verifyBlocks(
    blocks,
    [evidenceForModel, ...args.prior.map((p) => p.markdown), research?.notes ?? ''],
    allowed,
  );

  return {
    blocks,
    evidence: clampJson(evidenceForModel, 900_000) as Record<string, unknown>,
    research: { queries, sources: research?.sources ?? [], notes: research?.notes },
    notes: Array.from(new Set(notes)),
    verification,
    batch,
    toolCalls: gathered.toolResults.length,
  };
}
