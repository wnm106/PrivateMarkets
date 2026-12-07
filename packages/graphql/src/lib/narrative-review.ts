/**
 * Consistency review: a second reader checks a finished report against its own evidence.
 *
 * Numbers are already checked one by one (verifyBlocks). What that cannot see is a claim that is
 * wrong without containing a figure: "Strategy: middle-market credit" with no strategy data, a status
 * nobody recorded, an action described as underway, a summary that contradicts an earlier section, or
 * a value read from a different record that happens to share a name. A reviewer model looks for those.
 *
 * After a review, the report can be corrected before it is finished (fixSystemPrompt, applyEdits): an
 * editor proposes exact replacements for the flagged words, and only edits that keep to the evidence are
 * applied. What was changed is kept with the review; what was not stays flagged.
 *
 * Pure and dependency-free (one type import). The app runner and the MCP server both use it, so a review means the same
 * thing wherever it was made.
 */

import type { NarrativeBlock } from './narrative-spec';

export type ReviewSeverity = 'high' | 'medium' | 'low';
export type ReviewKind =
  | 'contradiction' | 'gap-vs-figure' | 'unsupported' | 'record-mixup' | 'stated-as-fact'
  | 'inaccurate' | 'language' | 'other';

export interface ReviewIssue {
  severity: ReviewSeverity;
  kind: ReviewKind;
  /** Section keys the issue touches. */
  sections: string[];
  /** The exact words in the report that raise the issue. Always found in the text; issues whose quote is not are dropped. */
  quote: string;
  problem: string;
  suggestion?: string;
  /** For an inaccurate figure: what the data shows, and the tool call that showed it. */
  checked?: string;
}

/** One figure the reviewer checked against the data before judging the report. */
export interface FigureCheck {
  section: string;
  /** The figure as the report states it. */
  claim: string;
  /** What the data showed, with its as-of date. */
  found: string;
  /** The tool and arguments that showed it, in a few words. */
  via: string;
  verdict: 'confirmed' | 'differs' | 'could-not-check';
  /** A figure that differed and was corrected in the report before it was finished. */
  corrected?: boolean;
}

export interface RunReview {
  issues: ReviewIssue[];
  reviewedAt: string;
  model?: string;
  sectionsReviewed: number;
  /** Issues the reviewer raised whose quote could not be found in the report, and so were discarded. */
  discarded: number;
  source: 'APP' | 'MCP';
  /** Figures checked against the data with tools before the review (an agentic review only). */
  checks?: FigureCheck[];
  /** Whether the writing was judged against the narrative's voice. */
  language?: boolean;
  /** What was corrected in the report, round by round, before it was finished. The issues above are what is still flagged. */
  corrections?: ReviewCorrection[];
  /** Review-and-correct rounds run on this report. */
  fixRounds?: number;
  /** Issues the first review found, before anything was corrected. */
  foundAtFirst?: number;
  /** Issues the editor looked at and left for a person, with why. */
  leftForPerson?: Array<{ quote: string; reason: string }>;
}

/** One change made to the report to answer a review issue. */
export interface ReviewCorrection {
  round: number;
  section: string;
  kind: ReviewKind;
  severity: ReviewSeverity;
  problem: string;
  /** The words the reviewer flagged. */
  flagged: string;
  /** The words as the report had them. */
  before: string;
  /** The words as the report has them now. Empty when the words were taken out. */
  after: string;
  /** For a figure: what the data shows, and how the reviewer knew. */
  checked?: string;
}

/** The narrative's own voice, so the reviewer judges the writing against what it was asked to be. */
export interface ReviewVoice {
  persona?: string;
  audience?: string;
  rules?: string[];
}

export interface ReviewPromptOptions {
  voice?: ReviewVoice;
  /** Judge the writing as well as the facts. */
  language?: boolean;
  /** Figures already checked against the data. Their verdicts are evidence for the review. */
  checks?: FigureCheck[];
  /** The reviewer may call read-only tools itself (an external assistant reviewing over MCP). */
  canUseTools?: boolean;
}

export interface ReviewSectionInput {
  key: string;
  title: string;
  markdown: string;
  /** Data gaps and caveats recorded when the section was written. */
  notes: string[];
  /** What the section's tool gathering reported finding. */
  findings?: string;
  /** Figures that could not be traced to evidence. */
  untraced?: string[];
}

export const REVIEW_CHECKLIST = `Look for these, and only these:
1. contradiction: two sections state incompatible facts about the same thing (a count, a share, a status, a date, a total).
2. gap-vs-figure: one section says something is "data not available" or absent while another section gives a value for it, or the reverse.
3. unsupported: a statement about the fund, the manager, or a borrower (strategy, status, rating, trend, intention, reason, activity, "no issues") that nothing in the section's own data, notes, or findings supports. A positive conclusion drawn from missing data counts.
4. record-mixup: a value attributed to a record that the evidence shows may belong to a different record, for example records that share a name, or a figure from a lookup by name.
5. stated-as-fact: an action, plan, or remediation described as already happening when the evidence does not show it.
6. inaccurate: a figure the data contradicts. Use it only for a figure a check below found to differ, or one that is wrong on the report's own numbers: a total that is not the sum of its parts, a bridge whose steps do not reach its end point, a rate that does not follow from its inputs, a figure annualised over the wrong period, a window that does not match the dates given. Give the right figure and how you know it in "checked".
7. other: a figure that is plainly the writer's own arithmetic presented as data, or an internal inconsistency in one section.`;

export const LANGUAGE_CHECKLIST = `Then judge the writing against the voice the report was asked for (below). Report these as kind "language", at most one per problem and at most eight in all, the ones that matter most first:
- buried lead: a section that does not open with its answer, or a headline that is a label ("Industry mix") rather than a finding with its figure.
- no "so what": a figure left without what it means for the fund, or the reader left to do the interpretation.
- hedged or vague: "somewhat", "relatively", "it appears", "may potentially", or a conclusion softened until it says nothing, where the evidence supports a plain statement.
- jargon or internal language: field codes, tool or system names, or process words ("ingestion", "populated", "records") outside the internal appendix.
- padding: a sentence that repeats a figure already said, restates the section title, or adds words without information.
- wrong register: language that does not fit the reader and writer named in the voice.
Severity for language is medium when it would make the reader misread or miss the point, low otherwise. Never raise a language issue against a figure: changing the words must not change a number. The suggestion is the sentence rewritten, in the report's voice, with the same figures.`;

function voiceBrief(voice?: ReviewVoice): string {
  if (!voice) return '';
  return [
    '## The voice the report was asked for',
    voice.persona ? `Writer: ${voice.persona}` : '',
    voice.audience ? `Reader: ${voice.audience}` : '',
    voice.rules?.length ? `The report's own rules:\n${voice.rules.map((r) => `- ${r}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

function checksBrief(all?: FigureCheck[]): string {
  // A figure already corrected in the report is no longer a claim to judge.
  const checks = all?.filter((c) => !c.corrected);
  if (!checks?.length) return '';
  return [
    '## Figures already checked against the data',
    'A reviewer checked these against the platform with read-only tools before you. Every check marked "differs" is an inaccurate issue unless the section itself explains the difference: report it with the figure the data shows in "checked". "could-not-check" is not an issue by itself.',
    ...checks.map((c) => `- [${c.section}] ${c.claim} -> ${c.verdict}: ${c.found} (${c.via})`),
  ].join('\n');
}

export function reviewSystemPrompt(options: ReviewPromptOptions = {}): string {
  const language = !!options.language;
  const kinds = '"contradiction"|"gap-vs-figure"|"unsupported"|"record-mixup"|"stated-as-fact"|"inaccurate"|"other"' + (language ? '|"language"' : '');
  return [
    `You are an independent reviewer of a finished, multi-section report built from a data platform. You did not write it. Your job is to find places where it says something its own evidence does not support, gets a figure wrong, or contradicts itself.${language ? ' You also judge whether the writing does its job for its reader.' : ' You do not rewrite it and you do not improve its style.'}`,
    REVIEW_CHECKLIST,
    options.canUseTools
      ? 'Before you judge, check the figures the report leans on against the data with read-only tools (query_data, compare_asof, analyze_rows, get_entity): every hero figure and KPI card, every figure the summary repeats, every bridge or total, and every figure listed as not traced. Recompute rates and annualisations from their inputs. A figure the data contradicts is an inaccurate issue.'
      : '',
    'Work in two steps. Step 1: list every statement in the report that something is absent, unavailable, unpopulated, zero, or "none" for the fund, the portfolio, or all borrowers (for example "no industry classification", "no covenant data", "0 non-accruals"). Step 2: for each one, look through ALL the other sections, including their tables and scorecards, for any value of that same thing. If another section shows one, that is a gap-vs-figure issue, and you must report it. Do the same in reverse for any figure a section gives that another section says is unavailable. A count of zero for something the fund plainly holds (zero positions in a fund another section values) is an inaccurate issue, not a finding.',
    language ? LANGUAGE_CHECKLIST : '',
    voiceBrief(options.voice),
    checksBrief(options.checks),
    'Rules for what you report:',
    '- Report an issue only if you can quote the exact words from the report (at most 200 characters, copied verbatim). If you cannot quote the exact words, do not report it.',
    '- Use each section\'s "Data notes" and "Findings" as the evidence for that section. A statement the notes plainly support is not an issue.',
    '- Prefer a few real issues to many doubtful ones. Severity is high when a reader could be misled about the fund or a borrower (every inaccurate figure in a headline, card or summary is high), medium when a statement is unsupported, low for tidy-ups. If the report is sound, return an empty list.',
    `Respond with ONLY JSON: { "absenceClaims": [ { "section": "section_key", "claim": "<what is said to be absent>", "shownElsewhere": true|false } ], "issues": [ { "severity": "high"|"medium"|"low", "kind": ${kinds}, "sections": ["section_key"], "quote": "<exact words>", "problem": "<one sentence>", "suggestion": "<one sentence: what the section should say or do instead>", "checked": "<for inaccurate: the right figure and how you know it>" } ] }`,
  ].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------------------
// Figure checks: the agentic step before the review
// ---------------------------------------------------------------------------

/** Most figures one review checks against the data. */
export const MAX_FIGURE_CHECKS = 16;

export function figureCheckSystemPrompt(args: { asOfDate: string; entityCode?: string | null }): string {
  return [
    'You are checking a finished report\'s figures against the data platform before an independent review. You did not write the report and you do not rewrite it.',
    `Pick the figures the report leans on, at most ${MAX_FIGURE_CHECKS}: every hero figure and KPI card, every figure the opening summary repeats, the end points and steps of every bridge or walk, any count of positions or borrowers, and every figure listed as not traced. Then check each with read-only tools: query_data or get_entity for a stored value, compare_asof for a change between dates, analyze_rows for a sum, share, weighted average or threshold. Recompute rates from their inputs, and check that an annualised figure was annualised over the period its statement covers (a six-month statement is multiplied by two, not four). Check that every bridge's steps add up to its end point.`,
    'Find fields with get_model_map and get_data_coverage; never guess a code. Do not check the same figure twice. Stop when you have checked what matters or the budget runs out.',
    `The report as-of date is ${args.asOfDate}.${args.entityCode ? ` The record is ${args.entityCode}; use it as entityCode for CONTEXT queries.` : ''}`,
    `Then reply with ONLY JSON: { "checks": [ { "section": "section_key", "claim": "<the figure as the report states it, with its label>", "found": "<what the data shows, with its as-of date>", "via": "<tool and the key argument, in a few words>", "verdict": "confirmed"|"differs"|"could-not-check" } ] }. A figure within rounding of the data (the last digit shown) is confirmed.`,
  ].join('\n\n');
}

/** Normalizes the checker's JSON. Unknown verdicts become could-not-check, so nothing is called wrong by accident. */
export function normalizeChecks(raw: unknown, sectionKeys: string[]): FigureCheck[] {
  const list: any[] = Array.isArray((raw as any)?.checks) ? (raw as any).checks : Array.isArray(raw) ? (raw as any[]) : [];
  const keys = new Set(sectionKeys);
  const verdicts: FigureCheck['verdict'][] = ['confirmed', 'differs', 'could-not-check'];
  return list.slice(0, MAX_FIGURE_CHECKS * 2).flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const claim = text(c.claim, 300).trim();
    if (!claim) return [];
    const section = keys.has(String(c.section)) ? String(c.section) : '';
    return [{
      section,
      claim,
      found: text(c.found, 400).trim() || 'not stated',
      via: text(c.via, 200).trim() || 'not stated',
      verdict: verdicts.includes(c.verdict) ? c.verdict : 'could-not-check',
    }];
  }).slice(0, MAX_FIGURE_CHECKS);
}

const clip = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.65);
  return `${text.slice(0, head)}\n[... ${text.length - max} characters omitted ...]\n${text.slice(text.length - (max - head))}`;
};

export function reviewUserPrompt(sections: ReviewSectionInput[]): string {
  const per = Math.min(12000, Math.max(3000, Math.floor(70000 / Math.max(sections.length, 1))));
  return sections.map((s) => [
    `## Section [${s.key}]: ${s.title}`,
    s.notes.length ? `Data notes: ${clip(s.notes.join(' | '), 1200)}` : 'Data notes: none',
    s.findings ? `Findings: ${clip(s.findings, 1500)}` : '',
    s.untraced?.length ? `Figures not traced to evidence: ${s.untraced.slice(0, 12).join(', ')}` : '',
    'Text:',
    clip(s.markdown, per),
  ].filter(Boolean).join('\n')).join('\n\n---\n\n');
}

/** Lowercases and reduces text to words and numbers, so a quote matches the text it was copied from whatever its markdown or punctuation. */
function plain(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const KINDS: ReviewKind[] = ['contradiction', 'gap-vs-figure', 'unsupported', 'record-mixup', 'stated-as-fact', 'inaccurate', 'language', 'other'];
const SEVERITIES: ReviewSeverity[] = ['high', 'medium', 'low'];
const ORDER: Record<ReviewSeverity, number> = { high: 0, medium: 1, low: 2 };

const text = (v: unknown, max: number): string => (v === null || v === undefined ? '' : String(v).slice(0, max));

/**
 * Turns the reviewer's JSON into issues, keeping only those whose quote really appears in the report.
 * A reviewer that invents a quote is discarded, so every issue shown can be found in the text.
 */
export function normalizeReview(
  raw: unknown,
  sections: Array<{ key: string; markdown: string }>,
): { issues: ReviewIssue[]; discarded: number } {
  const list: any[] = Array.isArray((raw as any)?.issues) ? (raw as any).issues : Array.isArray(raw) ? (raw as any[]) : [];
  const texts = new Map(sections.map((s) => [s.key, plain(s.markdown)]));
  const keys = new Set(sections.map((s) => s.key));
  const issues: ReviewIssue[] = [];
  let discarded = 0;
  for (const item of list.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const quote = text(item.quote, 400).trim();
    const problem = text(item.problem, 600).trim();
    if (!quote || !problem) { discarded++; continue; }
    const named = (Array.isArray(item.sections) ? item.sections : []).map((k: unknown) => String(k)).filter((k: string) => keys.has(k));
    const needle = plain(quote).slice(0, 80);
    const searched: string[] = named.length ? named : [...keys];
    const where = searched.filter((k: string) => (texts.get(k) ?? '').includes(needle));
    if (!needle || !where.length) { discarded++; continue; }
    issues.push({
      severity: SEVERITIES.includes(item.severity) ? item.severity : 'medium',
      kind: KINDS.includes(item.kind) ? item.kind : 'other',
      sections: named.length ? named : where,
      quote: quote.slice(0, 200),
      problem,
      ...(item.suggestion ? { suggestion: text(item.suggestion, 500) } : {}),
      ...(item.checked && String(item.checked).trim() ? { checked: text(item.checked, 500).trim() } : {}),
    });
  }
  issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  return { issues: issues.slice(0, 30), discarded };
}

/** One line for a banner: "3 issues (1 high)". */
export function reviewSummary(review: Pick<RunReview, 'issues'> | null | undefined): string {
  const issues = review?.issues ?? [];
  if (!issues.length) return 'No consistency issues found';
  const high = issues.filter((i) => i.severity === 'high').length;
  return `${issues.length} consistency issue${issues.length === 1 ? '' : 's'}${high ? ` (${high} high)` : ''}`;
}

/** Notes a section should address when it is written again to fix what a review found. */
export function reviewNotesFor(sectionKey: string, issues: ReviewIssue[]): string {
  return issues
    .filter((i) => i.sections.includes(sectionKey))
    .map((i) => `- ${i.problem} (you wrote: "${i.quote}")${i.checked ? ` The data shows: ${i.checked}` : ''}${i.suggestion ? ` Do this instead: ${i.suggestion}` : ''}`)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Correcting the report before it is finished
// ---------------------------------------------------------------------------

/** Review-and-correct rounds a run takes by default, and at most. */
export const DEFAULT_FIX_ROUNDS = 2;
export const MAX_FIX_ROUNDS = 3;
/** Most issues one correcting round takes on. */
export const MAX_FIXES_PER_ROUND = 20;

/** How many review-and-correct rounds a narrative's review settings ask for. Off (0) only when autoFix is false. */
export function fixRoundsFor(settings?: { autoFix?: boolean; fixRounds?: number } | null): number {
  if (settings?.autoFix === false) return 0;
  const n = Number(settings?.fixRounds);
  if (!Number.isFinite(n)) return DEFAULT_FIX_ROUNDS;
  return Math.max(0, Math.min(MAX_FIX_ROUNDS, Math.floor(n)));
}

/** One replacement an editor proposes for a flagged issue. */
export interface ReviewEdit {
  /** Index of the issue in the list the editor was given. */
  issue: number;
  section: string;
  find: string;
  replace: string;
}

export function fixSystemPrompt(voice?: ReviewVoice): string {
  return [
    'You are the editor of a finished, multi-section report built from a data platform. An independent reviewer has flagged problems in it. Correct each one with the smallest change that makes the report right, before the report goes to its reader.',
    'For each issue, propose exact replacements: "find" is words copied verbatim from ONE paragraph, table cell, card value or list item of the named section (keep any ** bold markers inside the words as they are; never span a table\'s | cell borders; at most 300 characters); "replace" is what those words should say. Keep the rest of the sentence as it is.',
    'Rules:',
    '- inaccurate: use the figure in "The data shows" exactly as given there, formatted the way the report formats figures. Change every place in the section that repeats the wrong figure, each as its own edit.',
    '- contradiction or gap-vs-figure: make the sections agree on the side the evidence supports ("The data shows", a section\'s figure checked against the data, or the section with the data). Change the side that is wrong, wherever it appears.',
    '- unsupported or stated-as-fact: take the claim out, or say plainly that the data does not show it. Never invent a reason, status or plan.',
    '- language: rewrite the words in the report\'s voice with exactly the same figures.',
    '- internal or process language ("data not available in the platform", field codes, tool names): say it as a reader would, or take it out.',
    '- Never introduce a figure that is not in the report, in "The data shows", or in the issue\'s suggestion. Never change a figure the issue does not name.',
    '- If an issue cannot be fixed with what you are given (a record mix-up you cannot resolve, a figure you do not have, a chart\'s plotted values), make no edit for it and list it under "skipped" with a one-sentence reason a person can act on.',
    voiceBrief(voice),
    'Respond with ONLY JSON: { "edits": [ { "issue": <issue number>, "section": "section_key", "find": "<exact words>", "replace": "<new words>" } ], "skipped": [ { "issue": <issue number>, "reason": "<one sentence>" } ] }',
  ].filter(Boolean).join('\n\n');
}

export function fixUserPrompt(sections: ReviewSectionInput[], issues: ReviewIssue[]): string {
  const list = issues.map((i, n) => [
    `### Issue ${n}: ${i.severity} ${i.kind} in ${i.sections.join(', ')}`,
    `Flagged words: "${i.quote}"`,
    `Problem: ${i.problem}`,
    i.checked ? `The data shows: ${i.checked}` : '',
    i.suggestion ? `Suggestion: ${i.suggestion}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
  return `# Issues to correct\n\n${list}\n\n# The report\n\n${reviewUserPrompt(sections)}`;
}

/** Reads the editor's JSON. Edits naming an issue that was not given, or with nothing to find, are dropped. */
export function normalizeEdits(raw: unknown, issueCount: number): { edits: ReviewEdit[]; skipped: Array<{ issue: number; reason: string }> } {
  const edits: ReviewEdit[] = [];
  const list: any[] = Array.isArray((raw as any)?.edits) ? (raw as any).edits : [];
  for (const e of list.slice(0, 80)) {
    const issue = Number(e?.issue);
    if (!Number.isInteger(issue) || issue < 0 || issue >= issueCount) continue;
    const find = text(e.find, 400);
    if (!find.trim()) continue;
    edits.push({ issue, section: text(e.section, 120).trim(), find, replace: text(e.replace, 600) });
  }
  const skipped = (Array.isArray((raw as any)?.skipped) ? (raw as any).skipped : []).flatMap((s: any) => {
    const issue = Number(s?.issue);
    const reason = text(s?.reason, 300).trim();
    return Number.isInteger(issue) && issue >= 0 && issue < issueCount && reason ? [{ issue, reason }] : [];
  });
  return { edits, skipped };
}

/** The figures written in a piece of text, as plain numbers ("$1,234.50M" gives "1234.5"). */
export function numbersIn(value: string): string[] {
  const cleaned = value.replace(/\d{4}-\d{2}-\d{2}/g, ' ');
  return (cleaned.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => String(Number(n.replace(/,/g, ''))));
}

const sameNumbers = (a: string, b: string): boolean => numbersIn(a).sort().join('|') === numbersIn(b).sort().join('|');

/** Rewrites every text field of a block a reader sees. `fn` returns the field unchanged when it does not apply. */
function mapBlockText(block: NarrativeBlock, fn: (value: string, field: string) => string): NarrativeBlock {
  const f = (v: string | undefined, field: string) => (typeof v === 'string' ? fn(v, field) : v);
  const b: any = { ...block };
  if (b.note !== undefined) b.note = f(b.note, 'note');
  switch (block.type) {
    case 'markdown': b.text = f(block.text, 'text'); break;
    case 'hero':
      b.value = f(block.value, 'value'); b.label = f(block.label, 'label');
      if (block.text !== undefined) b.text = f(block.text, 'text');
      if (block.delta !== undefined) b.delta = f(block.delta, 'delta');
      break;
    case 'table': case 'scorecard':
      b.rows = block.rows.map((row) => row.map((cell) => (typeof cell === 'string' ? fn(cell, 'cell') : cell)));
      if (block.highlights) b.highlights = block.highlights.map((h) => (h.note ? { ...h, note: fn(h.note, 'note') } : h));
      break;
    case 'kpis':
      b.items = block.items.map((i) => ({ ...i, value: fn(i.value, 'value'), ...(i.detail !== undefined ? { detail: fn(i.detail, 'detail') } : {}) }));
      break;
    case 'insights':
      b.items = block.items.map((i) => ({ ...i, title: fn(i.title, 'title'), detail: fn(i.detail, 'detail') }));
      break;
    case 'callouts':
      b.items = block.items.map((i) => ({ ...i, title: fn(i.title, 'title'), fields: i.fields.map((x) => ({ ...x, value: fn(x.value, 'value') })) }));
      break;
    case 'chart':
      if (block.annotations) b.annotations = block.annotations.map((a) => ({ ...a, text: fn(a.text, 'annotation') }));
      break;
    default: break;
  }
  return b as NarrativeBlock;
}

/** Fields that may be emptied by an edit: running text. A card's value or a cell may not be blanked. */
const PROSE_FIELDS = new Set(['text', 'note', 'detail', 'annotation']);

export interface AppliedEdits {
  /** The sections with every accepted edit applied. Sections no edit touched are returned as they were. */
  sections: Array<{ key: string; blocks: NarrativeBlock[] }>;
  /** Section keys that changed. */
  changed: string[];
  corrections: ReviewCorrection[];
  /** Edits not applied, and why. */
  rejected: Array<{ issue: number; find: string; reason: string }>;
}

/**
 * Applies an editor's replacements to the report's blocks, keeping only those that stay with the evidence:
 * the words must be found in the named section; a language edit must keep exactly the same figures; any
 * other edit may only use figures already in the report or in the issue (what the data shows, the
 * suggestion). A card value or table cell is never blanked. Each edit replaces the first place its words
 * appear in the section.
 */
export function applyEdits(args: {
  sections: Array<{ key: string; blocks: NarrativeBlock[] }>;
  issues: ReviewIssue[];
  edits: ReviewEdit[];
  round: number;
}): AppliedEdits {
  const blocksBy = new Map(args.sections.map((s) => [s.key, s.blocks]));
  const reportNumbers = new Set<string>();
  for (const s of args.sections) for (const b of s.blocks) mapBlockText(b, (v) => { numbersIn(v).forEach((n) => reportNumbers.add(n)); return v; });
  const changed = new Set<string>();
  const corrections: ReviewCorrection[] = [];
  const rejected: AppliedEdits['rejected'] = [];

  for (const edit of args.edits) {
    const issue = args.issues[edit.issue];
    const reject = (reason: string) => rejected.push({ issue: edit.issue, find: edit.find, reason });
    if (edit.find === edit.replace) { reject('no change'); continue; }
    // The section the edit names, or else the issue's own sections in order.
    const candidates = blocksBy.has(edit.section) ? [edit.section] : issue.sections.filter((k) => blocksBy.has(k));
    if (issue.kind === 'language' && !sameNumbers(edit.find, edit.replace)) { reject('a wording change may not change a figure'); continue; }
    const allowed = new Set([...reportNumbers, ...numbersIn(issue.checked ?? ''), ...numbersIn(issue.suggestion ?? '')]);
    const foreign = numbersIn(edit.replace).filter((n) => !allowed.has(n) && !numbersIn(edit.find).includes(n));
    if (foreign.length) { reject(`introduces a figure the report and the data do not show (${foreign.join(', ')})`); continue; }

    let done = false;
    let blanked = false;
    for (const key of candidates) {
      const blocks = blocksBy.get(key)!;
      const next = blocks.map((b) => {
        if (done) return b;
        return mapBlockText(b, (value, field) => {
          if (done || blanked || !value.includes(edit.find)) return value;
          const result = value.replace(edit.find, () => edit.replace);
          if (!result.trim() && !PROSE_FIELDS.has(field)) { blanked = true; return value; }
          done = true;
          return result.replace(/ {2,}/g, ' ');
        });
      });
      if (blanked) break;
      if (done) {
        blocksBy.set(key, next);
        changed.add(key);
        corrections.push({
          round: args.round, section: key, kind: issue.kind, severity: issue.severity, problem: issue.problem,
          flagged: issue.quote, before: edit.find, after: edit.replace.trim(),
          ...(issue.checked ? { checked: issue.checked } : {}),
        });
        break;
      }
    }
    if (!done) reject(blanked ? 'would leave a figure or cell empty' : 'the words were not found in the section');
  }
  return {
    sections: args.sections.map((s) => ({ key: s.key, blocks: blocksBy.get(s.key) ?? s.blocks })),
    changed: [...changed],
    corrections,
    rejected,
  };
}

/** Issues one correcting round should take on: those that name a section, most serious first. */
export function fixableIssues(issues: ReviewIssue[]): ReviewIssue[] {
  return issues.filter((i) => i.sections.length > 0 && i.quote.trim()).slice(0, MAX_FIXES_PER_ROUND);
}

/**
 * Marks figure checks that differed and whose figure the corrections took out of the report. A check
 * is corrected when a correction in its section removed one of its claim's figures and put another in.
 */
export function markCorrectedChecks(checks: FigureCheck[] | undefined, corrections: ReviewCorrection[]): FigureCheck[] | undefined {
  if (!checks) return checks;
  return checks.map((c) => {
    if (c.verdict !== 'differs' || c.corrected) return c;
    const claimed = numbersIn(c.claim);
    const hit = corrections.some((x) => (!c.section || x.section === c.section)
      && claimed.some((n) => numbersIn(x.before).includes(n) && !numbersIn(x.after).includes(n)));
    return hit ? { ...c, corrected: true } : c;
  });
}

/**
 * The issues still flagged after a round: what the confirming review found, plus any earlier issue that
 * was not corrected and whose words are still in the report (a reviewer that does not raise it again has
 * not shown it is fixed). Most serious first.
 */
export function stillFlagged(args: {
  confirmed: ReviewIssue[];
  earlier: ReviewIssue[];
  correctedQuotes: string[];
  sections: Array<{ key: string; markdown: string }>;
}): ReviewIssue[] {
  const texts = new Map(args.sections.map((s) => [s.key, plain(s.markdown)]));
  const seen = new Set(args.confirmed.map((i) => plain(i.quote)));
  const corrected = new Set(args.correctedQuotes.map(plain));
  const carried = args.earlier.filter((i) => {
    const q = plain(i.quote);
    if (seen.has(q) || corrected.has(q)) return false;
    const needle = q.slice(0, 80);
    return i.sections.some((k) => (texts.get(k) ?? '').includes(needle));
  });
  return [...args.confirmed, ...carried].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]).slice(0, 30);
}

/** One line for the banner: "3 corrected before it was finished". */
export function correctionSummary(review: Pick<RunReview, 'corrections'> | null | undefined): string {
  const n = review?.corrections?.length ?? 0;
  return n ? `${n} correction${n === 1 ? '' : 's'} made before it was finished` : '';
}
