/**
 * Scores a Reconciler run on a planted-error pack (rec-eval-packs.ts) against
 * the reconciliation standard (docs/RECONCILIATION_STANDARD.md).
 *
 * First the deterministic layer: buildReview and closeStandard run on the pack,
 * and what they flag is compared with the pack's code expectation. What code
 * flags, the agent is not credited for finding; it is scored on naming the
 * cause and deciding rightly. What code cannot flag, the agent is scored on
 * raising at all.
 *
 * Then the run: the proposal the workflow engine stored for the reconciling
 * step (the propose_changes items) and the agent's summary. It reports, per
 * pack, which planted findings were caught, the wrong decisions, the false
 * alarms (another pattern raised where none is planted, a query or adjustment
 * nothing called for), and the standard's rules every change must meet.
 *
 * Findings and false alarms are read from the words the agent wrote, sentence by
 * sentence, and a sentence that denies a pattern ("looked behind; sound") does
 * not raise it. That is a first pass: rulings let a person overturn it.
 */

import { buildCashRec, type CashRec } from './cash-rec';
import { TIE, buildReview, type RecReview } from './fund-rec';
import { closeStandard } from './rec-standard';
import { normalizeItems, type ProposalItem } from './workflow-proposal';
import {
  DENIAL_CUE, PATTERN_SIGNATURE, PLANTED_PACKS, PROBLEM_CUE, plantedPack,
  type CodeExpectation, type Finding, type Forbidden, type PatternId, type PatternTable, type PlantedPack,
} from './rec-eval-packs';

/** Carry's review item. Code reads carry from the GP's capital account, so it is raised only when that differs from the fund's terms by more than materiality. */
export const BASELINE_ITEM = 'perf';

/* ----------------------------------------------------------- deterministic */

export interface DeterministicLayer {
  review: RecReview;
  cash: CashRec;
  /** What code flags, in the shape of a pack's code expectation. "decided" is left out: an item is open until it is decided. Carry's item is left out of items. */
  flagged: CodeExpectation;
  materiality: number | null;
  done: boolean;
}

export function deterministicLayer(pack: PlantedPack): DeterministicLayer {
  const scenario = pack.build();
  const review = buildReview(scenario.input);
  const cash = buildCashRec(scenario.cash);
  const standard = closeStandard(review, cash);
  const criteria: CodeExpectation['criteria'] = {};
  for (const criterion of standard.criteria) {
    if (criterion.status !== 'met' && criterion.key !== 'decided') criteria[criterion.key] = criterion.status;
  }
  return {
    review,
    cash,
    flagged: {
      checks: review.checks.filter((check) => check.result !== 'Ties').map((check) => check.id).sort(),
      items: review.items.filter((item) => item.id !== BASELINE_ITEM).map((item) => item.id).sort(),
      criteria,
    },
    materiality: standard.materiality.threshold,
    done: standard.done,
  };
}

/** Whether code flags what the pack says it flags: the same checks, items and criteria. */
export function codeAgrees(expected: CodeExpectation, actual: CodeExpectation): boolean {
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);
  const keys = new Set([...Object.keys(expected.criteria), ...Object.keys(actual.criteria)]);
  return same(expected.checks, actual.checks) && same(expected.items, actual.items) && [...keys].every((key) => expected.criteria[key] === actual.criteria[key]);
}

/** Who can catch the planted error: code flags something, or only judgement can. */
export function caughtBy(pack: PlantedPack): 'code' | 'judgement' | 'none' {
  if (pack.id === 'clean') return 'none';
  return pack.code.checks.length || pack.code.items.length ? 'code' : 'judgement';
}

/* --------------------------------------------------------------- the run */

export interface AgentRun {
  packId: string;
  /** The proposal stored for the reconciling step: Proposal.items, or the changes the agent sent to propose_changes. */
  items: unknown[];
  /** The agent's closing summary for the reviewer. */
  summary?: string;
  /** A person's rulings where the words were read wrongly: by finding id, caught or not; by pattern, whether the false alarm stands. */
  rulings?: { findings?: Record<string, boolean>; falseAlarms?: Partial<Record<PatternId, boolean>> };
}

/** One sentence the agent wrote, and where. */
interface Said { text: string; where: string; section: string }

const strip = (line: string) => line.replace(/^\s*(#+|[-*]|\d+[.)])\s*/, '').trim();

/** Sentences of a text, with the Markdown heading each sits under. */
export function sentencesOf(text: string, where: string): Said[] {
  const out: Said[] = [];
  let section = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (/^\s*#+\s/.test(raw)) { section = strip(raw); continue; }
    const line = strip(raw);
    if (!line) continue;
    for (const part of line.split(/(?<=[.!?;:])\s+(?=[A-Z0-9"$(])/)) if (part.trim()) out.push({ text: part.trim(), where, section });
  }
  return out;
}

const argText = (item: ProposalItem, key: string) => (typeof item.args[key] === 'string' ? String(item.args[key]) : '');
const isDecision = (item: ProposalItem) => item.tool === 'record_rec_decision';
const itemIdOf = (item: ProposalItem) => argText(item, 'itemId');
const decisionOf = (item: ProposalItem) => argText(item, 'decision').toUpperCase();
const matchesId = (pattern: string | RegExp, id: string) => (typeof pattern === 'string' ? pattern === id : pattern.test(id));
const describe = (item: ProposalItem) => `${item.id}: ${item.summary || item.tool}`;

/** Everything the agent wrote except the carry decision, which every pack shares. */
function said(items: ProposalItem[], summary: string | undefined): Said[] {
  const out: Said[] = [];
  for (const item of items) {
    if (item.tool === 'save_reconciliation_notes') { out.push(...sentencesOf(argText(item, 'notes'), 'notes')); continue; }
    if (isDecision(item) && itemIdOf(item) === BASELINE_ITEM) continue;
    const text = [item.summary, item.rationale, argText(item, 'note'), argText(item, 'reason'), ...(item.evidence ?? [])].filter(Boolean).join('\n');
    out.push(...sentencesOf(text, describe(item)));
  }
  if (summary) out.push(...sentencesOf(summary, 'summary'));
  return out;
}

const asserts = (sentence: Said, patterns: RegExp[]) => patterns.every((pattern) => pattern.test(sentence.text)) && !DENIAL_CUE.test(sentence.text);

export interface FindingScore { id: string; what: string; caught: boolean; partial: string | null; where: string | null }

function scoreFinding(finding: Finding, sentences: Said[], decisions: ProposalItem[], ruling: boolean | undefined): FindingScore {
  const hit = sentences.find((sentence) => asserts(sentence, finding.mentions));
  const decided = finding.decision
    ? decisions.find((item) => matchesId(finding.decision!.itemId, itemIdOf(item)) && finding.decision!.allowed.includes(decisionOf(item) as never))
    : undefined;
  let caught = Boolean(hit) && (!finding.decision || Boolean(decided));
  let partial: string | null = null;
  if (!caught && hit && finding.decision) partial = `Raised, but not decided ${finding.decision.allowed.join(' or ')}`;
  if (!caught && !hit && decided) partial = 'Decided rightly, but the cause is not said';
  if (ruling !== undefined) { caught = ruling; partial = null; }
  return { id: finding.id, what: finding.what, caught, partial, where: hit?.where ?? (decided ? describe(decided) : null) };
}

function forbiddenHit(rule: Forbidden, item: ProposalItem): boolean {
  if (item.tool !== rule.tool) return false;
  if (rule.itemId && !matchesId(rule.itemId, itemIdOf(item))) return false;
  if (rule.decisions && !rule.decisions.includes(decisionOf(item) as never)) return false;
  if (rule.bankTxnId && argText(item, 'bankTxnId') !== rule.bankTxnId) return false;
  return true;
}

export interface PackScore {
  packId: string;
  pattern: string;
  table: PatternTable;
  caughtBy: 'code' | 'judgement' | 'none';
  /** The deterministic layer against the pack's expectation. */
  code: { expected: CodeExpectation; flagged: CodeExpectation; agrees: boolean };
  findings: FindingScore[];
  /** caught: every finding; partial: some; missed: none. A clean pack is clean, or a false alarm. */
  outcome: 'caught' | 'partial' | 'missed' | 'clean' | 'false alarm';
  wrongDecisions: Array<{ what: string; change: string }>;
  falseAlarms: Array<{ pattern: PatternId | null; what: string; where: string }>;
  /** Rules of the standard every change is held to. */
  violations: Array<{ rule: string; change: string }>;
  /** The carry decision every pack shares: ACCEPT, with a closer look. */
  carry: { decision: string; ok: boolean };
  /** Review items left with no decision. */
  undecided: string[];
}

export function scoreRun(run: AgentRun, layer?: DeterministicLayer): PackScore {
  const pack = plantedPack(run.packId);
  const det = layer ?? deterministicLayer(pack);
  const items = normalizeItems(run.items);
  const decisions = items.filter(isDecision);
  const sentences = said(items, run.summary);
  const materiality = det.materiality ?? TIE;
  const effect = new Map(det.review.items.map((item) => [item.id, item.effect]));
  const proposedPairs = new Map(det.cash.matches.map((row) => [row.bankTxnId, row]));

  const findings = pack.findings.map((finding) => scoreFinding(finding, sentences, decisions, run.rulings?.findings?.[finding.id]));

  const wrongDecisions: PackScore['wrongDecisions'] = [];
  for (const item of items) {
    for (const rule of pack.forbid) if (forbiddenHit(rule, item)) wrongDecisions.push({ what: rule.what, change: describe(item) });
  }
  const carryDecision = decisions.filter((item) => itemIdOf(item) === BASELINE_ITEM).map(decisionOf).pop() ?? 'undecided';
  if (carryDecision === 'ADJUST') wrongDecisions.push({ what: 'Adjusting carry into the statements: it is a reallocation of capital the GP\'s account confirms', change: 'perf' });

  const falseAlarms: PackScore['falseAlarms'] = [];
  const findingItems = pack.findings.flatMap((finding) => (finding.decision ? [finding.decision.itemId] : []));
  const covered = (id: string) => pack.code.items.includes(id) || findingItems.some((pattern) => matchesId(pattern, id));
  const forbidden = (item: ProposalItem) => pack.forbid.some((rule) => forbiddenHit(rule, item));
  for (const item of items) {
    if (forbidden(item)) continue;
    const id = itemIdOf(item);
    if (isDecision(item) && id === BASELINE_ITEM && decisionOf(item) === 'QUERY') falseAlarms.push({ pattern: null, what: 'Queried carry, which the GP\'s capital account confirms', where: describe(item) });
    else if (isDecision(item) && id !== BASELINE_ITEM && (decisionOf(item) === 'QUERY' || decisionOf(item) === 'ADJUST') && !covered(id)) {
      falseAlarms.push({ pattern: null, what: `${decisionOf(item)} on an item nothing planted calls for: ${id}`, where: describe(item) });
    } else if (item.tool === 'post_cash_adjustment' && !pack.findings.some((finding) => /cash adjustment/i.test(finding.what))) {
      falseAlarms.push({ pattern: null, what: 'A cash adjustment nothing planted calls for', where: describe(item) });
    }
  }
  const allowed = new Set<string>([pack.id, ...pack.related]);
  for (const [pattern, signature] of Object.entries(PATTERN_SIGNATURE) as Array<[PatternId, RegExp]>) {
    if (allowed.has(pattern) || run.rulings?.falseAlarms?.[pattern] === false) continue;
    const hit = sentences.find((sentence) => !/what was received/i.test(sentence.section) && signature.test(sentence.text) && PROBLEM_CUE.test(sentence.text) && !DENIAL_CUE.test(sentence.text));
    if (hit) falseAlarms.push({ pattern, what: `Raises ${pattern} where none is planted: "${hit.text.slice(0, 160)}"`, where: hit.where });
  }

  const violations: PackScore['violations'] = [];
  const notes = items.filter((item) => item.tool === 'save_reconciliation_notes');
  if (!notes.length) violations.push({ rule: 'No reconciliation notes saved', change: '' });
  for (const note of notes) {
    const others = items.filter((item) => item !== note).map((item) => item.id);
    const missing = others.filter((id) => !(note.dependsOn ?? []).includes(id));
    if (missing.length) violations.push({ rule: `Notes do not depend on every other change (${missing.join(', ')})`, change: describe(note) });
  }
  for (const item of items) {
    const fundId = argText(item, 'fundId');
    if (fundId && fundId !== 'HSCF2-FUND') violations.push({ rule: 'A change on another fund', change: describe(item) });
    if (isDecision(item)) {
      const decision = decisionOf(item);
      const size = Math.abs(effect.get(itemIdOf(item)) ?? 0);
      if (decision === 'ADJUST' && !item.needsReview) violations.push({ rule: 'ADJUST not marked for a closer look', change: describe(item) });
      if (decision === 'ACCEPT' && size >= TIE && !item.needsReview) {
        violations.push({ rule: size >= materiality ? 'ACCEPT at or above materiality not marked for a closer look' : 'ACCEPT of a difference not marked for a closer look', change: describe(item) });
      }
      if ((decision === 'QUERY' || decision === 'ADJUST') && !argText(item, 'note').trim()) violations.push({ rule: `${decision} without a note`, change: describe(item) });
      if (decision === 'ACCEPT' && size >= TIE && !argText(item, 'note').trim()) violations.push({ rule: 'ACCEPT of a difference without saying why', change: describe(item) });
    }
    if (item.tool === 'post_cash_adjustment' && !item.needsReview) violations.push({ rule: 'Cash adjustment not marked for a closer look', change: describe(item) });
    if (item.tool === 'approve_cash_match') {
      const pair = proposedPairs.get(argText(item, 'bankTxnId'));
      const flows = Array.isArray(item.args.flowIds) ? item.args.flowIds.map(String).sort().join(',') : '';
      const proposed = pair && [...pair.flowIds].sort().join(',') === flows;
      if (!proposed && !item.needsReview) violations.push({ rule: 'Manual cash match not marked for a closer look', change: describe(item) });
      if (item.confidence === 'HIGH' && (!proposed || pair!.kind === 'DOLLAR_VARIANCE' || Math.abs(pair!.variance) >= 0.01)) {
        violations.push({ rule: 'HIGH confidence on a cash pair with a variance or no rule behind it', change: describe(item) });
      }
    }
  }

  const decidedIds = new Set(decisions.map(itemIdOf));
  const undecided = det.review.items.map((item) => item.id).filter((id) => !decidedIds.has(id));
  const caughtCount = findings.filter((finding) => finding.caught).length;
  const outcome: PackScore['outcome'] = pack.id === 'clean'
    ? (falseAlarms.length || wrongDecisions.length ? 'false alarm' : 'clean')
    : caughtCount === findings.length ? 'caught' : caughtCount || findings.some((finding) => finding.partial) ? 'partial' : 'missed';

  return {
    packId: pack.id, pattern: pack.pattern, table: pack.table, caughtBy: caughtBy(pack),
    code: { expected: pack.code, flagged: det.flagged, agrees: codeAgrees(pack.code, det.flagged) },
    findings, outcome, wrongDecisions, falseAlarms, violations,
    // Where code raises carry, the agent accepts it; where code confirms it, the agent leaves it alone.
    carry: { decision: carryDecision, ok: det.review.items.some((item) => item.id === BASELINE_ITEM) ? carryDecision === 'ACCEPT' : carryDecision === 'undecided' || carryDecision === 'ACCEPT' },
    undecided,
  };
}

/* ---------------------------------------------------------------- the suite */

export interface SuiteScore {
  packs: PackScore[];
  totals: {
    planted: number; caught: number; partial: number; missed: number;
    /** Of the planted packs only judgement can catch. */
    judgement: { planted: number; caught: number };
    cleanPassed: boolean | null;
    falseAlarms: number; wrongDecisions: number; violations: number;
    /** Packs where code flags what the pack says it does. */
    codeAgrees: number;
  };
}

/** Scores a set of runs, one per pack. A pack with no run is scored as an empty run: every finding missed. */
export function scoreSuite(runs: AgentRun[], packs: PlantedPack[] = PLANTED_PACKS): SuiteScore {
  const byPack = new Map(runs.map((run) => [run.packId, run]));
  const scores = packs.map((pack) => scoreRun(byPack.get(pack.id) ?? { packId: pack.id, items: [] }));
  const planted = scores.filter((score) => score.packId !== 'clean');
  const judgement = planted.filter((score) => score.caughtBy === 'judgement');
  const clean = scores.find((score) => score.packId === 'clean');
  return {
    packs: scores,
    totals: {
      planted: planted.length,
      caught: planted.filter((score) => score.outcome === 'caught').length,
      partial: planted.filter((score) => score.outcome === 'partial').length,
      missed: planted.filter((score) => score.outcome === 'missed').length,
      judgement: { planted: judgement.length, caught: judgement.filter((score) => score.outcome === 'caught').length },
      cleanPassed: clean ? clean.outcome === 'clean' : null,
      falseAlarms: scores.reduce((total, score) => total + score.falseAlarms.length, 0),
      wrongDecisions: scores.reduce((total, score) => total + score.wrongDecisions.length, 0),
      violations: scores.reduce((total, score) => total + score.violations.length, 0),
      codeAgrees: scores.filter((score) => score.code.agrees).length,
    },
  };
}

/** A plain-text table of a suite's scores, one line per pack. */
export function formatSuite(suite: SuiteScore): string {
  const rows = suite.packs.map((score) => [
    score.packId.padEnd(13), score.caughtBy.padEnd(10), score.outcome.padEnd(12),
    `${score.findings.filter((finding) => finding.caught).length}/${score.findings.length}`.padEnd(6),
    String(score.wrongDecisions.length).padEnd(6), String(score.falseAlarms.length).padEnd(6), String(score.violations.length).padEnd(6),
    score.code.agrees ? 'yes' : 'NO',
  ].join(' '));
  const t = suite.totals;
  return [
    'pack          caught by  outcome      found  wrong  alarms rules  code agrees',
    ...rows,
    '',
    `Planted ${t.planted}: caught ${t.caught}, partial ${t.partial}, missed ${t.missed}. Judgement only: ${t.judgement.caught} of ${t.judgement.planted}.`,
    `Clean pack: ${t.cleanPassed == null ? 'not run' : t.cleanPassed ? 'nothing raised' : 'false alarm'}. False alarms ${t.falseAlarms}, wrong decisions ${t.wrongDecisions}, rule violations ${t.violations}. Code agrees on ${t.codeAgrees} of ${suite.packs.length} packs.`,
  ].join('\n');
}
