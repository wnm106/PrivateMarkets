/**
 * The duplicate check for new wording: is it a field the catalog already has
 * (an alias), a qualified version of one, a figure worked out from others, or
 * new? One engine for every place a field can be made: the New fields review
 * on Import maps, the assistant's create_attribute, the Admin attribute form
 * and the load specialist. docs/NEW_FIELDS.md.
 *
 * Four tests, each reported on its own so a reviewer sees why:
 *   words    exact name or alias, the finance phrase groups, shared words, and
 *            qualifying words ("Adjusted", "LTM") that make it another figure
 *   meaning  the fields whose cards are closest in an embedding (runner.ts)
 *   figures  the wording's figures against the fields beside it in the same
 *            file: equal to one is an alias, equal to a sum or difference of
 *            two is a worked-out figure
 *   model    a model reads the wording, its values and the closest fields and
 *            gives its verdict; never a decision on its own
 *
 * Nothing here names a client, a field or an entity type.
 */

import { createHash } from 'node:crypto';
import { aliasPhrase } from '../semantic-aliases';
import { jaccard, tokensOf } from '../statement-template/normalize';
import { extraQualifiers, phraseGroup, QUALIFIERS } from '../financial-package/vocabulary';

export type Verdict = 'alias' | 'qualified' | 'calculated' | 'new';
export type WordHow = 'name' | 'alias' | 'synonym' | 'similar' | 'qualified';

export interface FieldCard {
  attributeId: string;
  attributeCode: string;
  attributeName: string;
  domainCode: string | null;
  dataType?: string | null;
  unit?: string | null;
  description?: string | null;
  section?: string | null;
  aliases: string[];
  /** The client's own field rather than a shared one. */
  clientOwned?: boolean;
}

/** One file's figures for the wording, by period or row, and the figures of the fields read beside it. */
export interface CandidateFigures {
  values: Record<string, number>;
  peers: Array<{ attributeCode: string; label: string; values: Record<string, number> }>;
}

export interface CandidateInput {
  wording: string;
  domainCode: string;
  dataType?: string | null;
  unit?: string | null;
  samples?: string[];
  figures?: CandidateFigures[];
  /** The section or lines around it, for the model. */
  context?: string | null;
}

export interface Neighbour {
  attributeId: string;
  attributeCode: string;
  attributeName: string;
  /** How close the words are, 0 to 1. */
  words: number;
  how: WordHow | null;
  /** Which alias or name matched, when one did. */
  matched?: string | null;
  /** Cosine similarity of the cards, 0 to 1, when the meaning test ran. */
  meaning: number | null;
  /** Whether the figures equal this field's in every period both hold. */
  figures: 'equal' | 'differs' | null;
  periodsCompared?: number;
  qualifiers: string[];
}

export interface TestResult {
  test: 'words' | 'meaning' | 'figures' | 'model';
  ran: boolean;
  finding: string;
}

export interface ModelAnswer {
  verdict: Verdict;
  attributeCode: string | null;
  formula: string | null;
  confidence: number;
  reason: string;
}

export interface Recommendation {
  verdict: Verdict;
  attributeId: string | null;
  attributeCode: string | null;
  attributeName: string | null;
  formula: string | null;
  confidence: number;
  reason: string;
  neighbours: Neighbour[];
  tests: TestResult[];
  checkedAt: string;
}

/* ------------------------------------------------------------ cards */

/** A field as one text: what the meaning test embeds. */
export function cardText(card: FieldCard): string {
  const parts = [
    `${card.attributeName} (${card.attributeCode})`,
    card.domainCode ? `Record type: ${card.domainCode}` : '',
    card.dataType ? `Type: ${card.dataType}${card.unit ? `, ${card.unit}` : ''}` : '',
    card.section ? `Section: ${card.section}` : '',
    card.description ? String(card.description).slice(0, 400) : '',
    card.aliases.length ? `Also called: ${card.aliases.slice(0, 12).join('; ')}` : '',
  ];
  return parts.filter(Boolean).join('. ');
}

export function cardHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

/** The wording as the meaning test asks with it. */
export function wordingText(input: CandidateInput): string {
  const samples = (input.samples || []).filter(Boolean).slice(0, 5);
  return [
    input.wording,
    `Record type: ${input.domainCode}`,
    input.dataType ? `Type: ${input.dataType}` : '',
    input.context ? `Context: ${String(input.context).slice(0, 200)}` : '',
    samples.length ? `Values: ${samples.join(', ')}` : '',
  ].filter(Boolean).join('. ');
}

/* ------------------------------------------------------------ words */

const meaningful = (label: string) => tokensOf(label).filter((token) => !QUALIFIERS.has(token));

function wordsAgainst(wording: string, label: string): { score: number; how: WordHow | null; qualifiers: string[] } {
  const phrase = aliasPhrase(wording);
  if (phrase && phrase === aliasPhrase(label)) return { score: 1, how: 'name', qualifiers: [] };
  const qualifiers = extraQualifiers(wording, label);
  const missing = extraQualifiers(label, wording);
  const group = phraseGroup(wording);
  const theirGroup = phraseGroup(label);
  // The same figure under qualifying words is another figure: "Adjusted EBITDA" beside EBITDA.
  if (qualifiers.length > 0 && missing.length === 0) {
    const core = meaningful(wording);
    const other = meaningful(label);
    const coreGroup = phraseGroup(core.join(' '));
    if ((coreGroup && coreGroup === theirGroup) || jaccard(core, other) >= 0.8) return { score: 0.8, how: 'qualified', qualifiers };
  }
  if (qualifiers.length === 0 && missing.length === 0 && group && group === theirGroup) return { score: 0.9, how: 'synonym', qualifiers: [] };
  const overlap = jaccard(tokensOf(wording), tokensOf(label));
  if (overlap >= 0.5) return { score: Math.min(0.85, 0.45 + overlap * 0.4), how: qualifiers.length ? 'qualified' : 'similar', qualifiers };
  return { score: overlap * 0.6, how: null, qualifiers };
}

/** Every field of the wording's record type, scored by its words: its name and each alias. */
export function wordsTest(input: CandidateInput, cards: FieldCard[]): Neighbour[] {
  const out: Neighbour[] = [];
  for (const card of cards) {
    if (card.domainCode && card.domainCode !== input.domainCode) continue;
    let best = { ...wordsAgainst(input.wording, card.attributeName), matched: card.attributeName as string | null };
    for (const alias of card.aliases) {
      const hit = wordsAgainst(input.wording, alias);
      const scored = hit.how === 'name' ? { ...hit, how: 'alias' as WordHow, score: 0.97 } : hit;
      if (scored.score > best.score) best = { ...scored, matched: alias };
    }
    out.push({
      attributeId: card.attributeId,
      attributeCode: card.attributeCode,
      attributeName: card.attributeName,
      words: Math.round(best.score * 100) / 100,
      how: best.how,
      matched: best.how ? best.matched : null,
      meaning: null,
      figures: null,
      qualifiers: best.qualifiers,
    });
  }
  return out.sort((a, b) => b.words - a.words);
}

/* ------------------------------------------------------------ figures */

const close = (left: number, right: number) => Math.abs(left - right) <= Math.max(1, Math.abs(right) * 0.001);

function shared(values: Record<string, number>, other: Record<string, number>): string[] {
  return Object.keys(values).filter((key) => Number.isFinite(values[key]) && Number.isFinite(other[key]) && values[key] !== 0);
}

export interface FiguresFinding {
  equal: Map<string, number>;
  differs: Map<string, number>;
  calculated: { formula: string; codes: string[]; periods: number } | null;
}

/**
 * The wording's figures against the figures of the fields read beside it.
 * Equal in every period both hold is an alias; a sum or difference of two is
 * a worked-out figure. One file is enough; more files only add periods.
 */
export function figuresTest(figures: CandidateFigures[] = []): FiguresFinding {
  const equal = new Map<string, number>();
  const differs = new Map<string, number>();
  const pairs = new Map<string, { formula: string; codes: string[]; ok: number; bad: number }>();
  for (const file of figures) {
    const peers = file.peers.filter((peer) => Object.keys(peer.values).length > 0).slice(0, 40);
    for (const peer of peers) {
      const keys = shared(file.values, peer.values);
      if (keys.length === 0) continue;
      const same = keys.every((key) => close(file.values[key], peer.values[key]));
      const target = same ? equal : differs;
      target.set(peer.attributeCode, (target.get(peer.attributeCode) || 0) + keys.length);
    }
    for (let i = 0; i < peers.length; i += 1) {
      for (let j = i + 1; j < peers.length; j += 1) {
        const a = peers[i];
        const b = peers[j];
        const keys = shared(file.values, a.values).filter((key) => Number.isFinite(b.values[key]));
        if (keys.length === 0) continue;
        const tries: Array<[string, (x: number, y: number) => number]> = [
          [`${a.label} + ${b.label}`, (x, y) => x + y],
          [`${a.label} - ${b.label}`, (x, y) => x - y],
          [`${b.label} - ${a.label}`, (x, y) => y - x],
        ];
        for (const [formula, op] of tries) {
          // Adding a zero is no evidence: each side must carry a figure.
          if (keys.some((key) => a.values[key] === 0 || b.values[key] === 0)) continue;
          const fits = keys.every((key) => close(file.values[key], op(a.values[key], b.values[key])));
          const entry = pairs.get(formula) || { formula, codes: [a.attributeCode, b.attributeCode], ok: 0, bad: 0 };
          if (fits) entry.ok += keys.length; else entry.bad += keys.length;
          pairs.set(formula, entry);
        }
      }
    }
  }
  const best = [...pairs.values()].filter((entry) => entry.ok > 0 && entry.bad === 0).sort((x, y) => y.ok - x.ok)[0];
  for (const code of differs.keys()) if (equal.has(code)) equal.delete(code);
  return { equal, differs, calculated: best ? { formula: best.formula, codes: best.codes, periods: best.ok } : null };
}

/* ------------------------------------------------------------ model */

export function judgePrompt(input: CandidateInput, neighbours: Neighbour[], cards: FieldCard[], finding: FiguresFinding): string {
  const byCode = new Map(cards.map((card) => [card.attributeCode, card]));
  const shown = neighbours.slice(0, 8).map((n) => {
    const card = byCode.get(n.attributeCode);
    return {
      code: n.attributeCode,
      name: n.attributeName,
      dataType: card?.dataType ?? null,
      description: card?.description ? String(card.description).slice(0, 200) : null,
      alsoCalled: (card?.aliases || []).slice(0, 6),
      wordsMatch: n.how,
      meaning: n.meaning,
      figures: n.figures,
    };
  });
  return [
    'You decide whether a wording found in an investment data file is a field the catalog already has.',
    `Record type: ${input.domainCode}. Wording: "${input.wording}".`,
    input.dataType ? `Its values look like ${input.dataType}.` : '',
    (input.samples || []).length ? `Sample values: ${(input.samples || []).slice(0, 8).join(', ')}.` : '',
    input.context ? `Where it was printed: ${String(input.context).slice(0, 300)}.` : '',
    finding.calculated ? `Its figures equal ${finding.calculated.formula} in ${finding.calculated.periods} period(s).` : '',
    '',
    'Answer one of:',
    '- "alias": it means exactly one listed field, only worded differently. Give that field\'s code.',
    '- "qualified": it is a different figure built on a listed field, such as an adjusted, pro forma, trailing or per-unit version. Give the field it qualifies.',
    '- "calculated": it is worked out from other fields (a total, a difference, a margin). Give the formula in field names.',
    '- "new": no listed field means it.',
    'Judge by meaning, not spelling. Adjusted, normalized, LTM, budget and ratio versions are not the plain figure.',
    'Pick a code only from the list. Give a confidence from 0 to 1 and a reason of at most 25 plain words.',
    '',
    `Closest fields (JSON): ${JSON.stringify(shown)}`,
    '',
    'Answer with JSON only: {"verdict":"alias|qualified|calculated|new","attributeCode":"CODE or null","formula":"text or null","confidence":0.0,"reason":"..."}',
  ].filter((line) => line !== '').join('\n');
}

export function parseJudge(text: string, neighbours: Neighbour[]): ModelAnswer | null {
  const open = text.indexOf('{');
  const closeAt = text.lastIndexOf('}');
  if (open < 0 || closeAt < open) return null;
  try {
    const parsed = JSON.parse(text.slice(open, closeAt + 1)) as Partial<ModelAnswer>;
    const verdict = (['alias', 'qualified', 'calculated', 'new'] as const).find((value) => value === parsed.verdict);
    if (!verdict) return null;
    const known = new Set(neighbours.map((n) => n.attributeCode));
    const code = typeof parsed.attributeCode === 'string' && known.has(parsed.attributeCode) ? parsed.attributeCode : null;
    // An alias or a qualified figure must name a field it was shown.
    if ((verdict === 'alias' || verdict === 'qualified') && !code) return null;
    const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
    return {
      verdict,
      attributeCode: code,
      formula: typeof parsed.formula === 'string' && parsed.formula.trim() ? parsed.formula.trim().slice(0, 200) : null,
      confidence,
      reason: String(parsed.reason || '').trim().slice(0, 240),
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ combine */

/** The most a verdict can claim from the model alone. */
export const MODEL_ALONE = 0.75;

export interface CheckParts {
  words: Neighbour[];
  meaning: Map<string, number> | null;
  meaningNote?: string | null;
  figures: FiguresFinding;
  model: ModelAnswer | null;
  modelNote?: string | null;
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** Put the four tests together into one recommendation, the reasons named. */
export function combine(input: CandidateInput, parts: CheckParts, now = new Date()): Recommendation {
  const neighbours = parts.words.map((n) => ({
    ...n,
    meaning: parts.meaning?.get(n.attributeId) ?? null,
    figures: parts.figures.equal.has(n.attributeCode) ? 'equal' as const : parts.figures.differs.has(n.attributeCode) ? 'differs' as const : null,
    periodsCompared: parts.figures.equal.get(n.attributeCode) ?? parts.figures.differs.get(n.attributeCode) ?? undefined,
  }));
  const rank = (n: Neighbour) => Math.max(n.words, n.meaning ?? 0) + (n.figures === 'equal' ? 0.5 : 0) - (n.figures === 'differs' ? 0.2 : 0);
  neighbours.sort((a, b) => rank(b) - rank(a));
  const top = neighbours.filter((n) => n.words >= 0.3 || (n.meaning ?? 0) >= 0.5 || n.figures).slice(0, 10);

  const tests: TestResult[] = [];
  const bestWords = [...neighbours].sort((a, b) => b.words - a.words)[0];
  tests.push({
    test: 'words',
    ran: true,
    finding: bestWords && bestWords.how
      ? `${bestWords.how === 'qualified' ? 'Qualified version of' : bestWords.how === 'synonym' ? 'Another finance name for' : bestWords.how === 'similar' ? 'Shares words with' : 'Same words as'} ${bestWords.attributeName}${bestWords.qualifiers.length ? ` (${bestWords.qualifiers.join(', ')})` : ''}.`
      : 'No field shares its words.',
  });
  const bestMeaning = parts.meaning ? [...neighbours].filter((n) => n.meaning != null).sort((a, b) => (b.meaning ?? 0) - (a.meaning ?? 0))[0] : null;
  tests.push({
    test: 'meaning',
    ran: Boolean(parts.meaning),
    finding: parts.meaning
      ? bestMeaning ? `Closest in meaning: ${bestMeaning.attributeName} (${pct(bestMeaning.meaning ?? 0)}).` : 'No field card is close.'
      : parts.meaningNote || 'Not run.',
  });
  const equalTo = neighbours.find((n) => n.figures === 'equal');
  const differsFrom = neighbours.filter((n) => n.figures === 'differs');
  tests.push({
    test: 'figures',
    ran: (input.figures || []).some((file) => Object.keys(file.values).length > 0),
    finding: equalTo
      ? `Equal to ${equalTo.attributeName} in ${equalTo.periodsCompared} period${equalTo.periodsCompared === 1 ? '' : 's'}.`
      : parts.figures.calculated
        ? `Equal to ${parts.figures.calculated.formula} in ${parts.figures.calculated.periods} period${parts.figures.calculated.periods === 1 ? '' : 's'}.`
        : differsFrom.length
          ? `Differs from ${differsFrom.slice(0, 3).map((n) => n.attributeName).join(', ')}.`
          : (input.figures || []).length ? 'No field beside it has the same figures.' : 'No figures to compare.',
  });
  tests.push({
    test: 'model',
    ran: Boolean(parts.model),
    finding: parts.model
      ? `${parts.model.verdict}${parts.model.attributeCode ? ` ${parts.model.attributeCode}` : ''}${parts.model.formula ? ` (${parts.model.formula})` : ''}: ${parts.model.reason}`
      : parts.modelNote || 'Not run.',
  });

  const pick = (verdict: Verdict, n: Neighbour | null, confidence: number, reason: string, formula: string | null = null): Recommendation => ({
    verdict,
    attributeId: n?.attributeId ?? null,
    attributeCode: n?.attributeCode ?? null,
    attributeName: n?.attributeName ?? null,
    formula,
    confidence: Math.round(Math.min(0.99, Math.max(0, confidence)) * 100) / 100,
    reason,
    neighbours: top,
    tests,
    checkedAt: now.toISOString(),
  });
  const byCode = (code: string | null) => (code ? neighbours.find((n) => n.attributeCode === code) || null : null);
  const model = parts.model;

  // Same words, or a stored alias: it is that field.
  const exact = neighbours.find((n) => n.how === 'name' || n.how === 'alias');
  if (exact && exact.figures !== 'differs') return pick('alias', exact, 0.99, `It is ${exact.attributeName} by ${exact.how === 'alias' ? `the alias "${exact.matched}"` : 'name'}.`);
  // The figures are the strongest evidence there is.
  if (equalTo && !(equalTo.qualifiers.length)) {
    const agree = model?.verdict === 'alias' && model.attributeCode === equalTo.attributeCode;
    return pick('alias', equalTo, agree ? 0.97 : 0.92, `Its figures equal ${equalTo.attributeName} in ${equalTo.periodsCompared} period${equalTo.periodsCompared === 1 ? '' : 's'}${equalTo.how ? ', and the words agree' : ''}.`);
  }
  if (parts.figures.calculated) {
    return pick('calculated', null, model?.verdict === 'calculated' ? 0.92 : 0.85, `Its figures equal ${parts.figures.calculated.formula}, so it is worked out, not stored.`, parts.figures.calculated.formula);
  }
  const qualified = neighbours.find((n) => n.how === 'qualified');
  if (qualified && (!model || model.verdict === 'qualified' || model.verdict === 'new')) {
    return pick('qualified', qualified, model?.verdict === 'qualified' ? 0.88 : 0.78, `It is ${qualified.attributeName} with ${qualified.qualifiers.join(', ') || 'a qualifier'}: a different figure, kept as a new field linked to it.`);
  }
  const synonym = neighbours.find((n) => n.how === 'synonym' && n.figures !== 'differs');
  if (synonym) {
    const agree = model?.verdict === 'alias' && model.attributeCode === synonym.attributeCode;
    return pick('alias', synonym, agree ? 0.92 : 0.82, `Finance packages use "${input.wording}" for ${synonym.attributeName}.`);
  }
  if (model && model.verdict !== 'new') {
    const n = byCode(model.attributeCode);
    if (model.verdict === 'calculated') return pick('calculated', null, Math.min(MODEL_ALONE, model.confidence), `The model reads it as worked out: ${model.reason}`, model.formula);
    if (n && n.figures !== 'differs') {
      const meaningBacks = (n.meaning ?? 0) >= 0.8;
      return pick(model.verdict, n, Math.min(meaningBacks ? 0.85 : MODEL_ALONE, model.confidence), `The model reads it as ${model.verdict === 'alias' ? '' : 'a version of '}${n.attributeName}: ${model.reason}`);
    }
  }
  const nearest = bestMeaning && (bestMeaning.meaning ?? 0) >= 0.88 && bestMeaning.figures !== 'differs' ? bestMeaning : null;
  if (nearest && !model) return pick('alias', nearest, 0.6, `Closest in meaning to ${nearest.attributeName} (${pct(nearest.meaning ?? 0)}); nothing else confirms it.`);
  const closest = Math.max(0, ...neighbours.map((n) => Math.max(n.words, n.meaning ?? 0)));
  const why = differsFrom.length
    ? `Named like ${differsFrom[0].attributeName} but its figures differ.`
    : model?.verdict === 'new' ? `No field means it: ${model.reason}` : 'No field shares its words, meaning or figures.';
  return pick('new', null, Math.max(0.5, 1 - closest), why);
}

/** The words test alone, for a quick guard where no model or embedding is at hand. */
export function quickCheck(input: CandidateInput, cards: FieldCard[], now = new Date()): Recommendation {
  return combine(input, { words: wordsTest(input, cards), meaning: null, meaningNote: 'Not run here.', figures: figuresTest(input.figures), model: null, modelNote: 'Not run here.' }, now);
}
