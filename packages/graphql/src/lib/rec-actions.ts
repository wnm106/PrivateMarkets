/**
 * The changes a fund reconciliation records: a decision on a review item, an
 * approved cash pair, a cash adjustment, and the reconciliation notes.
 *
 * These write the same records the reconciliation pages write, so a decision
 * made by a workflow and one made on the page are the same thing afterwards.
 * Every one reads the reconciliation first and refuses a change that no longer
 * fits it: an item that is gone, a bank transaction already paired, a
 * certified period.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCashRec } from './cash-rec-store';
import { explainedAdjustment, type AdjustmentSide, type CashRec, type CashRule, type CashRuleKind } from './cash-rec';
import { checkItemId, CITATION_LIMIT, FINDING_PREFIX, findingItemId, type CheckDecision, type Decision } from './fund-rec';
import { loadFundRec } from './fund-rec-store';
import { NOTES_LIMIT_BYTES } from './nav-breaks';
import { recOutcome } from './rec-digest';
import { endGoldenValue, writeGoldenValue } from './golden-write';

type FundRec = Awaited<ReturnType<typeof loadFundRec>>;

const stamp = (periodEnd: string) => periodEnd.replace(/-/g, '');
const slug = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const unique = () => Date.now().toString(36);

/**
 * The day a change made now is valid from: the date where it is earliest on earth (UTC-12). A person reads the
 * reconciliation as of their own today, so a value dated by UTC would be hidden all evening in the Americas: a
 * decision or a suggestion an agent made at 11pm in New York would be valid from tomorrow. Dated this way it is in
 * effect on every person's today; at most it is dated a day early, and knowledge time still says when it was made.
 */
export function today(now: Date = new Date()): string {
  return new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10);
}

function fail(error: { message?: string } | null | undefined, fallback: string): never {
  throw new Error(error?.message || fallback);
}

async function manualSourceId(supabase: SupabaseClient): Promise<string> {
  const { data, error } = await supabase.schema('entity_instances').from('source_registry').select('id').eq('source_code', 'MANUAL').single();
  if (error || !data?.id) fail(error, 'The Manual Entry source is not registered.');
  return data.id as string;
}

async function attributeDefs(supabase: SupabaseClient, codes: string[]): Promise<Map<string, { id: string; rank: number | null }>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code, default_precedence_rank').in('attribute_code', codes);
  if (error) fail(error, 'The attributes could not be read.');
  const found = new Map<string, { id: string; rank: number | null }>();
  for (const row of data || []) found.set(row.attribute_code, { id: row.id, rank: row.default_precedence_rank ?? null });
  const missing = codes.filter((code) => !found.has(code));
  if (missing.length > 0) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set up on this platform. Apply the latest database migrations.`);
  return found;
}

function numericOf(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface NewRecord {
  code: string;
  name: string;
  domainCode: string;
  templateCode: string;
  description: string;
  clientId: string;
  attributes: Record<string, string>;
  /** Records this one points at. This record is the parent of each link, as the pages write them. */
  links: Array<{ childId: string; type: string; code: string }>;
  /** Records that point at this one: each is the parent, this record the child. */
  parents?: Array<{ parentId: string; type: string; code: string }>;
  validFrom: string;
}

export async function createRecord(supabase: SupabaseClient, input: NewRecord): Promise<string> {
  if (!input.clientId) throw new Error('This fund has no client, so the change cannot be saved.');
  const defs = await attributeDefs(supabase, Object.keys(input.attributes));
  const sourceId = await manualSourceId(supabase);
  const template = await supabase.from('domain_templates').select('id').eq('template_code', input.templateCode).maybeSingle();
  if (template.error) fail(template.error, 'The record template could not be read.');

  const created = await supabase
    .from('master_entities')
    .insert({
      entity_code: input.code,
      entity_name: input.name,
      domain_code: input.domainCode,
      template_id: template.data?.id ?? null,
      description: input.description,
      client_id: input.clientId,
    })
    .select('id')
    .single();
  if (created.error || !created.data?.id) fail(created.error, 'The record could not be created.');
  const id = created.data.id as string;

  for (const [code, value] of Object.entries(input.attributes)) {
    const def = defs.get(code)!;
    const { error } = await supabase.from('entity_attribute_values').insert({
      entity_id: id,
      client_id: input.clientId,
      attribute_id: def.id,
      source_id: sourceId,
      golden_value: value,
      golden_value_numeric: numericOf(value),
      valid_from: input.validFrom,
      precedence_rank: def.rank,
    });
    if (error) fail(error, `${code} could not be saved.`);
  }
  for (const link of input.links) {
    const { error } = await supabase.from('entity_relationships').insert({
      parent_entity_id: id,
      child_entity_id: link.childId,
      relationship_type: link.type,
      relationship_code: link.code,
      is_primary: true,
      valid_from: input.validFrom,
    });
    if (error) fail(error, 'The record could not be linked.');
  }
  for (const link of input.parents ?? []) {
    const { error } = await supabase.from('entity_relationships').insert({
      parent_entity_id: link.parentId,
      child_entity_id: id,
      relationship_type: link.type,
      relationship_code: link.code,
      is_primary: true,
      valid_from: input.validFrom,
    });
    if (error) fail(error, 'The record could not be linked.');
  }
  return id;
}

/** Replaces the manual value of each attribute from `asOf`. Earlier values stay in history. */
export async function setAttributes(supabase: SupabaseClient, entityId: string, attributes: Record<string, string>, asOf: string): Promise<void> {
  const entries = Object.entries(attributes).filter(([, value]) => value !== '');
  if (entries.length === 0) return;
  const defs = await attributeDefs(supabase, entries.map(([code]) => code));
  const sourceId = await manualSourceId(supabase);
  for (const [code, value] of entries) {
    const def = defs.get(code)!;
    // write_value keeps the value before `asOf`, and what was known before now, as they were.
    try {
      await writeGoldenValue(supabase, {
        entityId,
        attributeId: def.id,
        sourceId,
        validFrom: asOf,
        value: {
          golden_value: value,
          golden_value_numeric: numericOf(value),
          precedence_rank: 1,
          is_manual_override: true,
        },
      });
    } catch (error) {
      fail(error as { message?: string }, `${code} could not be saved.`);
    }
  }
}

async function fundClientId(supabase: SupabaseClient, fundId: string): Promise<string> {
  const { data, error } = await supabase.from('master_entities').select('client_id').eq('id', fundId).maybeSingle();
  if (error) fail(error, 'The fund could not be read.');
  return (data?.client_id as string | null) || '';
}

/** The close record for the period. Created the first time anything is decided, as on the page. */
async function ensureClose(supabase: SupabaseClient, rec: FundRec, asOf: string): Promise<string> {
  if (rec.closeEntityId) return rec.closeEntityId;
  return createRecord(supabase, {
    code: `${rec.fundCode}-CLOSE-${stamp(rec.periodEnd)}`,
    name: `${rec.periodLabel} close`,
    domainCode: 'FUND_CLOSE',
    templateCode: 'FUND_CLOSE_STANDARD',
    description: `Close of ${rec.fundName} for the period ended ${rec.periodEnd}.`,
    clientId: await fundClientId(supabase, rec.fundId),
    attributes: { CLOSE_PERIOD_END: rec.periodEnd, CLOSE_SIGNOFF: 'NOT_STARTED' },
    links: [{ childId: rec.fundId, type: 'Close of fund', code: 'CLOSE_FUND' }],
    validFrom: asOf,
  });
}

function requireOpen(rec: FundRec): void {
  if (rec.certified) throw new Error(`${rec.periodLabel} of ${rec.fundName} is certified. Reopen the period before changing it.`);
}

export interface PeriodRef {
  /** Fund record id or fund code. */
  fundId: string;
  /** YYYY-MM-DD. Omitted means the period now closing. */
  periodEnd?: string | null;
}

export interface DecisionInput extends PeriodRef {
  /** A review item's id, or check:<check id> for a break. */
  itemId: string;
  /** ACCEPT, ADJUST or QUERY on a review item; EXPLAIN on a break. Empty clears the decision. */
  decision: Decision | CheckDecision | '';
  note?: string | null;
}

const ITEM_DECISIONS: readonly string[] = ['ACCEPT', 'ADJUST', 'QUERY'];

/** What is wrong with a decision before anything is read. Empty means it can be recorded. */
export function decisionProblem(input: { decision: string; note?: string | null; itemId?: string }): string | null {
  const onCheck = String(input.itemId || '').startsWith('check:');
  if (input.decision === '') return null;
  if (String(input.itemId || '').startsWith(FINDING_PREFIX)) {
    if (!ITEM_DECISIONS.includes(input.decision)) return 'A finding is decided with ACCEPT (noted, nothing changes), ADJUST or QUERY.';
    if (!String(input.note || '').trim()) {
      return input.decision === 'QUERY' ? 'A query needs a note with the question for the administrator.'
        : input.decision === 'ADJUST' ? 'An adjustment needs a note saying what is adjusted and why.'
          : 'Accepting a finding needs a note saying why nothing changes.';
    }
    return null;
  }
  if (onCheck) {
    if (input.decision !== 'EXPLAIN') return 'A break is cleared with EXPLAIN and a note. Fixing the figures clears it too.';
    if (!String(input.note || '').trim()) return 'An explained break needs a note saying why it breaks and why that is acceptable.';
    return null;
  }
  if (!ITEM_DECISIONS.includes(input.decision)) return 'decision must be ACCEPT, ADJUST, or QUERY.';
  if (input.decision !== 'ACCEPT' && !String(input.note || '').trim()) {
    return input.decision === 'ADJUST'
      ? 'An adjustment needs a note saying what is adjusted and why.'
      : 'A query needs a note with the question for the administrator.';
  }
  return null;
}

/** What a decision or suggestion is on: a review item, or a check that breaks. */
interface RecSubject {
  key: string;
  title: string;
  /** NAV effect for an item; the difference for a break. */
  effect: number | null;
  dispositionId: string | null;
  kind: 'item' | 'check' | 'finding';
  decision: string | null;
  /** The open finding whose fix clears this item, when there is one. */
  heldBy?: string | null;
}

/** Finds the item or breaking check an id names: an item id, or check:<id> (a bare check id is read as one too). */
export function recSubject(rec: Pick<FundRec, 'items' | 'checks' | 'periodLabel'> & Partial<Pick<FundRec, 'findings'>>, itemId: string): RecSubject {
  const item = rec.items.find((candidate) => candidate.id === itemId);
  if (item) return { key: item.id, title: item.title, effect: item.effect, dispositionId: item.dispositionId, kind: 'item', decision: item.decision, heldBy: item.heldBy ?? null };
  if (itemId.startsWith(FINDING_PREFIX)) {
    const finding = (rec.findings ?? []).find((candidate) => candidate.id === itemId);
    if (finding) return { key: finding.id, title: finding.title, effect: finding.amount, dispositionId: finding.dispositionId, kind: 'finding', decision: finding.decision };
    throw new Error(`"${itemId}" is not a finding of ${rec.periodLabel}. On this period: ${(rec.findings ?? []).map((candidate) => candidate.id).join(', ') || 'none'}.`);
  }
  const checkId = itemId.startsWith('check:') ? itemId.slice(6) : itemId;
  const check = rec.checks.find((candidate) => candidate.id === checkId && candidate.result === 'Break');
  if (check) {
    return {
      key: checkItemId(check.id), title: check.label, effect: check.difference, dispositionId: check.dispositionId ?? null, kind: 'check',
      // A lapsed explanation is still on file: the break is open again, but the decision is there to clear or replace.
      decision: check.explained ? 'EXPLAIN' : null,
    };
  }
  const known = [...rec.items.map((candidate) => candidate.id), ...rec.checks.filter((candidate) => candidate.result === 'Break').map((candidate) => checkItemId(candidate.id))].join(', ') || 'none';
  throw new Error(`"${itemId}" is not a review item or a break of ${rec.periodLabel}. Open on this period: ${known}.`);
}

/** The decision record for one item or break, made the first time anything is kept on it. */
async function dispositionFor(supabase: SupabaseClient, rec: FundRec, subject: RecSubject, attributes: Record<string, string>, asOf: string) {
  const closeId = await ensureClose(supabase, rec, asOf);
  if (subject.dispositionId) {
    await setAttributes(supabase, subject.dispositionId, attributes, asOf);
    return { closeId, dispositionId: subject.dispositionId };
  }
  const dispositionId = await createRecord(supabase, {
    code: `${rec.fundCode}-REC-${stamp(rec.periodEnd)}-${slug(subject.key)}`,
    name: subject.title,
    domainCode: 'REC_DISPOSITION',
    templateCode: 'REC_DISPOSITION_STANDARD',
    description: `${subject.kind === 'check' ? 'Break' : subject.kind === 'finding' ? 'Finding' : 'Decision'} on ${subject.title}, ${rec.periodLabel} close.`,
    clientId: await fundClientId(supabase, rec.fundId),
    attributes: Object.fromEntries(Object.entries({ DISPOSITION_ITEM: subject.key, ...attributes }).filter(([, value]) => value !== '')),
    links: [{ childId: closeId, type: 'Decision on close', code: 'DISPOSITION_CLOSE' }],
    validFrom: asOf,
  });
  return { closeId, dispositionId };
}

/**
 * What recording a decision writes on the decision record: the decision, its note and the NAV effect (for a break,
 * the difference it was explained at); or, for an empty decision, the decision on file ended from the date. A write
 * of an empty value is skipped, so clearing has to end the value rather than write a blank over it.
 */
export function decisionChange(subject: Pick<RecSubject, 'effect' | 'dispositionId'>, decision: string, note: string): { set: Record<string, string>; end: string[] } {
  // Cleared, the record has no decision, no note and no effect from the date; a suggestion on it stays.
  if (!decision) return { set: {}, end: subject.dispositionId ? ['DISPOSITION_DECISION', 'DISPOSITION_NOTE', 'DISPOSITION_EFFECT'] : [] };
  return {
    set: { DISPOSITION_DECISION: decision, DISPOSITION_NOTE: note.trim(), DISPOSITION_EFFECT: subject.effect == null ? '' : String(subject.effect) },
    end: [],
  };
}

/** Ends the manual value of each attribute from `asOf`: the record has no value from then. Earlier values stay in history. */
async function endAttributes(supabase: SupabaseClient, entityId: string, codes: string[], asOf: string): Promise<void> {
  if (codes.length === 0) return;
  const defs = await attributeDefs(supabase, codes);
  const sourceId = await manualSourceId(supabase);
  for (const code of codes) {
    try {
      await endGoldenValue(supabase, { entityId, attributeId: defs.get(code)!.id, sourceId, from: asOf });
    } catch (error) {
      fail(error as { message?: string }, `${code} could not be cleared.`);
    }
  }
}

/**
 * Accept the administrator's figure on a review item, propose an adjustment, or query the administrator;
 * or explain a break, which then stops blocking certification. An empty decision clears the one on file.
 * The reconciliation page and the assistant's record_rec_decision both record through this.
 */
export async function recordRecDecision(supabase: SupabaseClient, input: DecisionInput, asOf: string = today()) {
  const problem = decisionProblem(input);
  if (problem) throw new Error(problem);
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  requireOpen(rec);
  const subject = recSubject(rec, input.itemId);
  if (subject.kind === 'item' && input.decision === 'EXPLAIN') throw new Error('EXPLAIN is for a break. Decide a review item with ACCEPT, ADJUST or QUERY.');
  if (subject.heldBy && input.decision) {
    const cause = rec.findings.find((finding) => finding.id === subject.heldBy);
    throw new Error(`${subject.title} is covered by the finding "${cause?.title ?? subject.heldBy}": the cause is in our own load, so it clears when the load is fixed. Decide the finding first if you disagree with it.`);
  }
  const change = decisionChange(subject, input.decision, String(input.note || ''));
  // A decision changed after the review was submitted is a review that has changed: the submission no longer stands.
  if (rec.gate.submitted && rec.closeEntityId) await endAttributes(supabase, rec.closeEntityId, ['CLOSE_SUBMITTED_BY', 'CLOSE_SUBMITTED_AT'], asOf);
  if (!input.decision) {
    if (subject.dispositionId) await endAttributes(supabase, subject.dispositionId, change.end, asOf);
    return {
      fund: rec.fundName, period: rec.periodLabel, item: subject.title, decision: null,
      navEffect: subject.kind === 'item' ? subject.effect : null, difference: subject.kind === 'check' ? subject.effect : null,
      replaced: subject.decision, closeId: rec.closeEntityId ?? null, dispositionId: subject.dispositionId,
    };
  }
  const { closeId, dispositionId } = await dispositionFor(supabase, rec, subject, change.set, asOf);
  return {
    fund: rec.fundName,
    period: rec.periodLabel,
    item: subject.title,
    decision: input.decision || null,
    navEffect: subject.kind === 'item' ? subject.effect : null,
    difference: subject.kind === 'check' ? subject.effect : null,
    replaced: subject.decision,
    closeId,
    dispositionId,
  };
}

export interface SuggestionInput extends PeriodRef {
  /** A review item's id, or check:<check id> for a break. */
  itemId: string;
  /** ACCEPT, ADJUST or QUERY on a review item; EXPLAIN or QUERY on a break; VERIFIED on a check that ties. */
  decision: Decision | CheckDecision | 'VERIFIED';
  /** The note the decision would be recorded with. For a query, the question to the administrator. */
  note?: string | null;
  /** The write-up: the cause, the evidence on file and what settles it. */
  why: string;
  confidence?: string | null;
  /** Who suggests it: the agent and the run. */
  by?: string | null;
  /** The rows the write-up rests on, and what each shows. */
  evidence?: Array<{ ref?: unknown; says?: unknown }> | null;
}

/** The longest write-up or note a suggestion keeps: one value of the decision record stays well under the index limit. */
export const SUGGESTION_LIMIT_BYTES = 2000;

/**
 * Keeps an agent's suggestion and write-up on an item or break, for a person to record or decide otherwise.
 * It decides nothing: the item stays open and the break keeps blocking until a person records a decision.
 */
export async function suggestRecDecision(supabase: SupabaseClient, input: SuggestionInput, asOf: string = today()) {
  const why = String(input.why || '').trim();
  const note = String(input.note || '').trim();
  if (!why) throw new Error('A suggestion needs a write-up: the cause, the evidence on file and what settles it.');
  const onCheck = input.itemId.startsWith('check:');
  if (input.itemId.startsWith(FINDING_PREFIX)) throw new Error('A finding is raised with raise_rec_finding, not suggested on.');
  if (onCheck ? !['EXPLAIN', 'QUERY', 'VERIFIED'].includes(input.decision) : !ITEM_DECISIONS.includes(input.decision)) {
    throw new Error(onCheck ? 'For a break, suggest EXPLAIN (with the explanation as the note) or QUERY (with the question). For a check that ties and that you looked behind, VERIFIED.' : 'decision must be ACCEPT, ADJUST, or QUERY.');
  }
  const encoder = new TextEncoder();
  for (const [label, text] of [['write-up', why], ['note', note]] as const) {
    const size = encoder.encode(text).length;
    if (size > SUGGESTION_LIMIT_BYTES) throw new Error(`The ${label} is ${size.toLocaleString('en-US')} bytes; a suggestion keeps at most ${SUGGESTION_LIMIT_BYTES.toLocaleString('en-US')}. Shorten it.`);
  }
  const confidence = String(input.confidence || '').toUpperCase();
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  requireOpen(rec);
  const subject = input.decision === 'VERIFIED' ? tiedSubject(rec, input.itemId) : recSubject(rec, input.itemId);
  const { dispositionId } = await dispositionFor(supabase, rec, subject, {
    DISPOSITION_SUGGESTED: input.decision,
    DISPOSITION_SUGGESTED_NOTE: note,
    DISPOSITION_SUGGESTED_WHY: why,
    DISPOSITION_SUGGESTED_CONFIDENCE: ['HIGH', 'MEDIUM', 'LOW'].includes(confidence) ? confidence : '',
    DISPOSITION_SUGGESTED_BY: String(input.by || '').trim(),
    ...(input.evidence ? { DISPOSITION_EVIDENCE: citationsFor(rec, input.evidence) } : {}),
  }, asOf);
  return { fund: rec.fundName, period: rec.periodLabel, item: subject.title, suggested: input.decision, decided: subject.decision, dispositionId };
}

/** A check that ties, for the agent to mark as looked behind. A check that breaks is written up, not verified. */
function tiedSubject(rec: Pick<FundRec, 'checks' | 'periodLabel'>, itemId: string): RecSubject {
  const checkId = itemId.startsWith('check:') ? itemId.slice(6) : itemId;
  const check = rec.checks.find((candidate) => candidate.id === checkId);
  if (!check) throw new Error(`"${itemId}" is not a check of ${rec.periodLabel}. Its checks: ${rec.checks.map((candidate) => checkItemId(candidate.id)).join(', ')}.`);
  if (check.result !== 'Ties') throw new Error(`${check.label} does not tie (${check.result}). VERIFIED is for a tie you looked behind; write a break up with EXPLAIN or QUERY.`);
  return { key: checkItemId(check.id), title: check.label, effect: null, dispositionId: check.dispositionId ?? null, kind: 'check', decision: null };
}

const CITATION_KINDS = ['position', 'transaction', 'line', 'check', 'item'];

/**
 * The rows a write-up rests on, checked against the period: a citation that names a kind of row has to name one the
 * reconciliation holds, so the evidence a person opens is really there. Anything else is kept as words.
 */
function citationsFor(rec: FundRec, raw: Array<{ ref?: unknown; says?: unknown }> | null | undefined): string {
  const cites = (raw ?? [])
    .map((entry) => ({ ref: String(entry?.ref ?? '').trim(), says: String(entry?.says ?? '').trim() }))
    .filter((entry) => entry.ref);
  if (cites.length > CITATION_LIMIT) throw new Error(`Cite at most ${CITATION_LIMIT} rows: the ones the conclusion rests on, not every row read.`);
  const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
  for (const cite of cites) {
    const at = cite.ref.indexOf(':');
    const kind = at > 0 ? cite.ref.slice(0, at).trim().toLowerCase() : '';
    if (!CITATION_KINDS.includes(kind)) continue;
    const key = cite.ref.slice(at + 1).trim();
    const found = kind === 'position' ? rec.holdings.rows.some((row) => row.id === key || same(row.name, key)) || rec.rollCompare.rows.some((row) => row.id === key || same(row.name, key)) || rec.roll.rows.some((row) => !row.header && (row.id === key || same(row.name, key)))
      : kind === 'transaction' ? rec.rollCompare.rows.some((row) => row.transactions.some((txn) => txn.id === key))
        : kind === 'line' ? rec.statements.some((statement) => statement.lines.some((line) => line.id === key || same(line.label, key)))
          : kind === 'check' ? rec.checks.some((check) => check.id === key)
            : rec.items.some((item) => item.id === key);
    if (!found) throw new Error(`"${cite.ref}" is not a ${kind} of ${rec.periodLabel}. Cite a row the reconciliation holds, or describe a document page in words (for example "NAV pack, page 13").`);
    if (!cite.says) throw new Error(`Say what "${cite.ref}" shows: the figure or fact on that row the conclusion rests on.`);
  }
  return cites.length ? JSON.stringify(cites) : '';
}

const FINDING_SUGGESTIONS: readonly string[] = ['QUERY', 'ADJUST', 'ACCEPT', 'FIX'];

export interface FindingInput extends PeriodRef {
  /** A short stable key for the finding, for example stale-mark-atlas. Raising the same key again replaces the write-up. */
  key: string;
  /** The finding in one line. */
  title: string;
  /** The write-up: the cause, the evidence on file and what settles it. */
  why: string;
  /** QUERY the administrator, ADJUST, ACCEPT (noted, nothing changes) or FIX (the cause is in our own load). */
  suggested: string;
  /** The note or query it would be recorded with. */
  note?: string | null;
  /** Dollars of NAV at stake. Omitted when it is not an amount. */
  amount?: number | null;
  /** The breaks (check:<id>) and review items this one cause explains. */
  covers?: string[] | null;
  /** The rows the finding rests on, and what each shows. */
  evidence?: Array<{ ref?: unknown; says?: unknown }> | null;
  confidence?: string | null;
  by?: string | null;
}

/**
 * Raises something the checks and review items do not carry, or the one cause behind several of them, as a finding on
 * the close. It decides nothing, and it stands between the period and certification until a person decides it (or,
 * for a fix, until the entries it covers have cleared).
 */
export async function raiseRecFinding(supabase: SupabaseClient, input: FindingInput, asOf: string = today()) {
  const title = String(input.title || '').trim();
  const why = String(input.why || '').trim();
  const note = String(input.note || '').trim();
  const key = slug(String(input.key || title)).toLowerCase();
  const suggested = String(input.suggested || '').toUpperCase();
  if (!title) throw new Error('A finding needs a title: what it is, in one line.');
  if (!key) throw new Error('A finding needs a key: a short stable name, for example stale-mark-atlas.');
  if (!why) throw new Error('A finding needs a write-up: the cause, the evidence on file and what settles it.');
  if (!FINDING_SUGGESTIONS.includes(suggested)) throw new Error('suggested must be QUERY, ADJUST, ACCEPT or FIX.');
  if (suggested === 'QUERY' && !note) throw new Error('A finding that suggests a query needs the question for the administrator as its note.');
  const encoder = new TextEncoder();
  for (const [label, text] of [['write-up', why], ['note', note]] as const) {
    const size = encoder.encode(text).length;
    if (size > SUGGESTION_LIMIT_BYTES) throw new Error(`The ${label} is ${size.toLocaleString('en-US')} bytes; a finding keeps at most ${SUGGESTION_LIMIT_BYTES.toLocaleString('en-US')}. Shorten it.`);
  }
  const amount = input.amount == null ? null : Number(input.amount);
  if (amount != null && !Number.isFinite(amount)) throw new Error('amount must be a number of dollars, or omitted.');
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  requireOpen(rec);
  if (!rec.statementId) throw new Error(`${rec.periodLabel} of ${rec.fundName} has no administrator pack on file, so there is nothing to raise a finding on.`);
  // Each covered entry has to be one the reconciliation carries, so a finding never hides something that is not there.
  const known = new Set([...rec.items.map((item) => item.id), ...rec.checks.filter((check) => check.result !== 'Ties').map((check) => checkItemId(check.id))]);
  const covers = [...new Set((input.covers ?? []).map((entry) => String(entry).trim()).filter(Boolean))];
  const unknown = covers.filter((entry) => !known.has(entry));
  if (unknown.length) throw new Error(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not a break or review item of ${rec.periodLabel}. Open on this period: ${[...known].join(', ') || 'none'}.`);
  if (suggested === 'FIX' && covers.length === 0) throw new Error('A fix names the breaks and items it clears in covers, so it closes itself once they have cleared.');
  const id = findingItemId(key);
  const existing = rec.findings.find((finding) => finding.id === id);
  const subject: RecSubject = { key: id, title, effect: amount, dispositionId: existing?.dispositionId ?? null, kind: 'finding', decision: existing?.decision ?? null };
  const confidence = String(input.confidence || '').toUpperCase();
  const { dispositionId } = await dispositionFor(supabase, rec, subject, {
    DISPOSITION_TITLE: title,
    DISPOSITION_AMOUNT: amount == null ? '' : String(amount),
    DISPOSITION_COVERS: covers.join(','),
    ...(input.evidence ? { DISPOSITION_EVIDENCE: citationsFor(rec, input.evidence) } : {}),
    DISPOSITION_SUGGESTED: suggested,
    DISPOSITION_SUGGESTED_NOTE: note,
    DISPOSITION_SUGGESTED_WHY: why,
    DISPOSITION_SUGGESTED_CONFIDENCE: ['HIGH', 'MEDIUM', 'LOW'].includes(confidence) ? confidence : '',
    DISPOSITION_SUGGESTED_BY: String(input.by || '').trim(),
  }, asOf);
  return {
    fund: rec.fundName, period: rec.periodLabel, finding: id, title, suggested, amount, covers, decided: existing?.decision ?? null, dispositionId,
    blocksCertification: true,
  };
}

export interface SubmitInput extends PeriodRef {
  /** Sign-in email of the person submitting or certifying. */
  by: string;
}

/**
 * Submits the review for certification: the reviewer's sign-off, kept with who and when. Refused while anything is
 * left to settle. Only a person submits; an agent's tools do not reach this.
 */
export async function submitRecReview(supabase: SupabaseClient, input: SubmitInput, asOf: string = today()) {
  const by = String(input.by || '').trim().toLowerCase();
  if (!by) throw new Error('Sign in to submit the review.');
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  requireOpen(rec);
  if (rec.gate.submitBlock) throw new Error(`The review cannot be submitted yet: ${rec.gate.submitBlock}.`);
  const closeId = await ensureClose(supabase, rec, asOf);
  await setAttributes(supabase, closeId, { CLOSE_SUBMITTED_BY: by, CLOSE_SUBMITTED_AT: new Date().toISOString(), CLOSE_SIGNOFF: 'DONE' }, asOf);
  return { fund: rec.fundName, period: rec.periodLabel, submittedBy: by, closeId, certifier: rec.gate.approver, twoPerson: rec.gate.twoPerson };
}

/** Takes a submitted review back, so it can be changed. The decisions stay as they are. */
export async function withdrawRecReview(supabase: SupabaseClient, input: PeriodRef, asOf: string = today()) {
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  if (rec.closeEntityId && rec.gate.submitted) {
    await endAttributes(supabase, rec.closeEntityId, ['CLOSE_SUBMITTED_BY', 'CLOSE_SUBMITTED_AT'], asOf);
    await setAttributes(supabase, rec.closeEntityId, { CLOSE_SIGNOFF: 'IN_PROGRESS' }, asOf);
  }
  return { fund: rec.fundName, period: rec.periodLabel, withdrawn: Boolean(rec.gate.submitted), closeId: rec.closeEntityId ?? null };
}

/** Why this person cannot certify the period now, or null when they can. Read again on the server at the moment of certifying. */
export function certifyProblem(rec: Pick<FundRec, 'certified' | 'certifyBlock' | 'gate' | 'periodLabel' | 'fundName'>, by: string): string | null {
  const who = by.trim().toLowerCase();
  if (!who) return 'Sign in to certify.';
  if (rec.certified) return `${rec.periodLabel} of ${rec.fundName} is already certified.`;
  if (rec.certifyBlock) return `${rec.certifyBlock}.`;
  if (rec.gate.twoPerson && rec.gate.submitted?.by.trim().toLowerCase() === who) {
    return `This fund asks for a second person: ${rec.gate.submitted.by} submitted the review, so someone else certifies it${rec.gate.approver ? ` (${rec.gate.approver})` : ''}.`;
  }
  return null;
}

/**
 * Marks the close certified on its records, after reading the reconciliation again: a certification is refused when
 * the gate is not met at that moment, whatever the page showed. The caller then records the certification itself.
 */
export async function certifyRecClose(supabase: SupabaseClient, input: SubmitInput, asOf: string = today()) {
  const by = String(input.by || '').trim().toLowerCase();
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  const problem = certifyProblem(rec, by);
  if (problem) throw new Error(problem);
  const closeId = await ensureClose(supabase, rec, asOf);
  const nav = rec.navProposed ?? rec.navReported;
  await setAttributes(supabase, closeId, { CLOSE_CERTIFIED_AT: asOf, CLOSE_CERTIFIED_NAV: nav == null ? '' : String(nav), CLOSE_CERTIFIED_BY: by }, asOf);
  if (rec.statementId) await setAttributes(supabase, rec.statementId, { STATEMENT_CERTIFIED: 'true' }, asOf);
  return { fund: rec.fundName, period: rec.periodLabel, closeId, certifiedBy: by, certifiedNav: nav, submittedBy: rec.gate.submitted?.by ?? null };
}

export interface CashPairing {
  kind: CashRuleKind;
  confidence: number;
  variance: number;
}

const sameSet = (left: string[], right: string[]) => left.length === right.length && [...left].sort().join('|') === [...right].sort().join('|');

/**
 * Checks a pair against the cash reconciliation and says how it is recorded.
 * A pair the rules already propose keeps the rule's kind and confidence;
 * any other pair is a manual one. Throws when the pair cannot be made.
 */
export function cashPairing(rec: CashRec, bankTxnId: string, flowIds: string[]): CashPairing {
  const ids = [...new Set(flowIds.filter(Boolean))];
  const txn = rec.transactions.find((row) => row.id === bankTxnId);
  if (!txn) throw new Error('That bank transaction is not in this period of the cash reconciliation.');
  if (txn.status === 'APPROVED') throw new Error(`Bank transaction ${txn.code} is already paired. Unmatch it on the cash reconciliation before pairing it again.`);
  if (ids.length === 0) throw new Error('Choose at least one cash flow to pair with the bank transaction.');
  let total = 0;
  for (const id of ids) {
    const flow = rec.flows.find((row) => row.id === id);
    if (!flow) throw new Error(`Cash flow ${id} is not in this period of the cash reconciliation.`);
    if (flow.status === 'APPROVED') throw new Error(`Cash flow ${flow.code} is already paired to a bank transaction.`);
    total += flow.amount;
  }
  const proposed = rec.matches.find((match) => match.status === 'PROPOSED' && match.bankTxnId === bankTxnId && (match.bankTxnIds?.length ?? 1) === 1 && sameSet(match.flowIds, ids));
  if (proposed) return { kind: proposed.kind, confidence: proposed.confidence, variance: proposed.variance };
  return { kind: 'MANUAL', confidence: 1, variance: Math.round((txn.amount - total) * 100) / 100 };
}

export interface CashMatchInput extends PeriodRef {
  bankTxnId: string;
  flowIds: string[];
  /** More bank transactions in the same pair, for a cash flow settled by several wires. */
  bankTxnIds?: string[];
}

/**
 * Pair one bank transaction (or several, for a split) with the positional cash flows it settled. A pair a
 * rule proposes keeps that rule; when the rule's named difference explains the gap, the difference is
 * booked as a bank adjustment with the rule's reason, so the pair still ties.
 */
export async function approveCashMatch(supabase: SupabaseClient, input: CashMatchInput, asOf: string = today()) {
  const rec = await loadCashRec(supabase, input.fundId, input.periodEnd, asOf, null);
  const flowIds = [...new Set((input.flowIds || []).map(String).filter(Boolean))];
  const extra = [...new Set((input.bankTxnIds || []).map(String).filter((id) => id && id !== input.bankTxnId))];
  for (const id of extra) {
    const other = rec.transactions.find((row) => row.id === id);
    if (!other) throw new Error('A bank transaction in the pair is not in this period of the cash reconciliation.');
    if (other.status === 'APPROVED') throw new Error(`Bank transaction ${other.code} is already paired. Unmatch it before pairing it again.`);
  }
  const proposal = rec.matches.find((match) => match.status === 'PROPOSED' && match.bankTxnId === input.bankTxnId && sameSet(match.flowIds, flowIds) && sameSet(match.bankTxnIds.slice(1), extra));
  const pairing = extra.length && proposal
    ? { kind: proposal.kind, confidence: proposal.confidence, variance: proposal.variance }
    : extra.length ? splitPairing(rec, input.bankTxnId, extra, flowIds) : cashPairing(rec, input.bankTxnId, flowIds);
  const txn = rec.transactions.find((row) => row.id === input.bankTxnId)!;
  const ruleId = proposal?.ruleId && rec.rules.some((rule) => rule.id === proposal.ruleId && rule.persisted) ? proposal.ruleId : null;
  const matchId = await createRecord(supabase, {
    code: `${rec.fundCode}-MATCH-${stamp(rec.periodEnd)}-${txn.code}-${unique()}`,
    name: txn.description || txn.code,
    domainCode: 'CASH_MATCH',
    templateCode: 'CASH_MATCH_STANDARD',
    description: `${flowIds.length} positional cash flow${flowIds.length === 1 ? '' : 's'} paired to ${extra.length ? `${extra.length + 1} bank transactions` : txn.description || 'a bank transaction'}.`,
    clientId: rec.clientId,
    attributes: {
      MATCH_RULE: pairing.kind,
      MATCH_STATUS: 'APPROVED',
      MATCH_CONFIDENCE: String(pairing.confidence),
      MATCH_VARIANCE: String(pairing.variance),
      MATCH_PERIOD_END: rec.periodEnd,
      ...(ruleId ? { MATCH_RULE_ID: ruleId } : {}),
    },
    links: [
      { childId: input.bankTxnId, type: 'Match to bank transaction', code: 'MATCH_BANK_TXN' },
      ...extra.map((childId) => ({ childId, type: 'Match to bank transaction', code: 'MATCH_BANK_TXN' })),
      ...flowIds.map((childId) => ({ childId, type: 'Match to cash flow', code: 'MATCH_CASHFLOW' })),
    ],
    validFrom: asOf,
  });
  let adjustmentId: string | null = null;
  if (proposal?.explained) {
    const entry = explainedAdjustment(proposal.explained);
    const reason = `${proposal.explained.reason} (${proposal.ruleName}, ${txn.description || txn.code})`;
    adjustmentId = await createRecord(supabase, {
      code: `${rec.fundCode}-CASH-ADJ-${stamp(rec.periodEnd)}-${unique()}`,
      name: reason.slice(0, 80),
      domainCode: 'CASH_ADJUSTMENT',
      templateCode: 'CASH_ADJUSTMENT_STANDARD',
      description: `Booked with the pair: the rule's named difference. ${reason}`,
      clientId: rec.clientId,
      attributes: { ADJ_AMOUNT: String(entry.amount), ADJ_SIDE: entry.side, ADJ_REASON: reason, ADJ_PERIOD_END: rec.periodEnd, ADJ_STATUS: 'POSTED' },
      links: [{ childId: rec.fundId, type: 'Adjustment of fund', code: 'ADJUSTMENT_FUND' }],
      validFrom: asOf,
    });
  }
  return {
    fund: rec.fundName, periodEnd: rec.periodEnd, matchId, bankTransaction: txn.code, bankAmount: txn.amount, cashFlows: flowIds.length,
    ...(extra.length ? { bankTransactions: extra.length + 1 } : {}),
    ...pairing,
    ...(adjustmentId && proposal?.explained ? { explained: proposal.explained, adjustmentId } : {}),
  };
}

/** A split pair: one or more cash flows against several bank transactions, as a person makes it. */
function splitPairing(rec: CashRec, bankTxnId: string, extra: string[], flowIds: string[]): { kind: CashRuleKind; confidence: number; variance: number } {
  const first = cashPairing(rec, bankTxnId, flowIds);
  const others = extra.reduce((total, id) => total + (rec.transactions.find((row) => row.id === id)?.amount ?? 0), 0);
  return { kind: 'MANUAL', confidence: 1, variance: Math.round((first.variance + others) * 100) / 100 };
}

export interface CashAdjustmentInput extends PeriodRef {
  amount: number;
  side: AdjustmentSide;
  reason: string;
}

/** Post a reconciling entry to one side of the cash reconciliation. */
export async function postCashAdjustment(supabase: SupabaseClient, input: CashAdjustmentInput, asOf: string = today()) {
  const amount = Number(input.amount);
  const reason = String(input.reason || '').trim();
  if (!Number.isFinite(amount) || amount === 0) throw new Error('An adjustment needs an amount that is not zero.');
  if (input.side !== 'POSITION' && input.side !== 'BANK') throw new Error('side must be POSITION or BANK.');
  if (!reason) throw new Error('An adjustment needs a reason.');
  const rec = await loadCashRec(supabase, input.fundId, input.periodEnd, asOf, null);
  const adjustmentId = await createRecord(supabase, {
    code: `${rec.fundCode}-CASH-ADJ-${stamp(rec.periodEnd)}-${unique()}`,
    name: reason.slice(0, 80),
    domainCode: 'CASH_ADJUSTMENT',
    templateCode: 'CASH_ADJUSTMENT_STANDARD',
    description: reason,
    clientId: rec.clientId,
    attributes: {
      ADJ_AMOUNT: String(amount),
      ADJ_SIDE: input.side,
      ADJ_REASON: reason,
      ADJ_PERIOD_END: rec.periodEnd,
      ADJ_STATUS: 'POSTED',
    },
    links: [{ childId: rec.fundId, type: 'Adjustment of fund', code: 'ADJUSTMENT_FUND' }],
    validFrom: asOf,
  });
  return { fund: rec.fundName, periodEnd: rec.periodEnd, adjustmentId, amount, side: input.side, residualBefore: rec.summary.residual };
}

export interface CashUnmatchInput extends PeriodRef {
  /** The approved pair to undo. */
  matchId: string;
}

/**
 * Undo an approved pair. Its status is Rejected from the As Of date, so the bank transaction and
 * its cash flows are open again from then on (and the rules may propose them again), while the
 * pair still reads as approved at earlier dates.
 */
export async function unmatchCash(supabase: SupabaseClient, input: CashUnmatchInput, asOf: string = today()) {
  const rec = await loadCashRec(supabase, input.fundId, input.periodEnd, asOf, null);
  const match = rec.matches.find((row) => row.id === input.matchId && row.status === 'APPROVED');
  if (!match) throw new Error('That pair is not approved in this period of the cash reconciliation.');
  await setAttributes(supabase, match.id, { MATCH_STATUS: 'REJECTED' }, asOf);
  return { fund: rec.fundName, periodEnd: rec.periodEnd, matchId: match.id, bankTxnId: match.bankTxnId, cashFlows: match.flowIds.length };
}

export interface CashRulesInput extends PeriodRef {
  /** Every rule in the order it runs, with whether it is on. Priority is taken from the order. */
  rules: Array<Pick<CashRule, 'id' | 'enabled'>>;
}

/**
 * Save the fund's match rules: their order and which are on. A fund still on the default rules
 * gets its own copy of them the first time they change; after that each rule is updated in place.
 */
export async function saveCashRules(supabase: SupabaseClient, input: CashRulesInput, asOf: string = today()) {
  const rec = await loadCashRec(supabase, input.fundId, input.periodEnd, asOf, null);
  // The fund's own rules. The client's rules are changed through their own approval (cash-rule-actions.ts).
  const own = rec.rules.filter((rule) => rule.level !== 'CLIENT');
  const byId = new Map(own.map((rule) => [rule.id, rule]));
  const order = (input.rules || []).filter((rule) => byId.has(rule.id));
  if (order.length !== own.length || new Set(order.map((rule) => rule.id)).size !== own.length) {
    throw new Error('Send every match rule of the fund once, in the order they should run.');
  }
  const next = order.map((rule, place) => ({ ...byId.get(rule.id)!, enabled: Boolean(rule.enabled), priority: (place + 1) * 10 }));
  if (own.some((rule) => !rule.persisted)) {
    if (!rec.clientId) throw new Error('This fund has no client, so the rules cannot be saved.');
    for (const rule of next) {
      await createRecord(supabase, {
        code: `${rec.fundCode}-RULE-${rule.kind}`,
        name: rule.name,
        domainCode: 'CASH_MATCH_RULE',
        templateCode: 'CASH_MATCH_RULE_STANDARD',
        description: rule.name,
        clientId: rec.clientId,
        attributes: {
          RULE_KIND: rule.kind,
          RULE_PRIORITY: String(rule.priority),
          RULE_ENABLED: rule.enabled ? 'true' : 'false',
          RULE_DATE_DAYS: String(rule.dateDays),
          RULE_AMOUNT_TOLERANCE: String(rule.amountTolerance),
          RULE_MAX_ITEMS: String(rule.maxItems),
        },
        links: [],
        parents: [{ parentId: rec.fundId, type: 'Match rule of fund', code: 'FUND_CASH_RULE' }],
        validFrom: asOf,
      });
    }
    return { fund: rec.fundName, created: next.length, changed: 0 };
  }
  let changed = 0;
  for (const rule of next) {
    const prev = byId.get(rule.id)!;
    const attributes: Record<string, string> = {};
    if (prev.enabled !== rule.enabled) {
      attributes.RULE_ENABLED = rule.enabled ? 'true' : 'false';
      // A rule with a state reads its state, not the switch: keep the two in step.
      if (prev.state === 'ON' || prev.state === 'OFF') attributes.RULE_STATE = rule.enabled ? 'ON' : 'OFF';
    }
    if (prev.priority !== rule.priority) attributes.RULE_PRIORITY = String(rule.priority);
    if (!Object.keys(attributes).length) continue;
    await setAttributes(supabase, rule.id, attributes, asOf);
    changed += 1;
  }
  return { fund: rec.fundName, created: 0, changed };
}

export interface NotesInput extends PeriodRef {
  notes: string;
}

/**
 * Keep the reconciliation notes on the period's close. The outcome line beside
 * them is not taken from the writer: it is read from the reconciliation as it
 * stands when the notes are saved, so the two cannot disagree about the facts.
 */
export async function saveRecNotes(supabase: SupabaseClient, input: NotesInput, asOf: string = today()) {
  const notes = String(input.notes || '').trim();
  if (!notes) throw new Error('The notes are empty.');
  // The close keeps the notes as one value, and the store refuses a long one with an index error.
  const size = new TextEncoder().encode(notes).length;
  if (size > NOTES_LIMIT_BYTES) throw new Error(`The notes are ${size.toLocaleString('en-US')} bytes; the close keeps at most ${NOTES_LIMIT_BYTES.toLocaleString('en-US')}. Shorten them and save again.`);
  const rec = await loadFundRec(supabase, input.fundId, input.periodEnd, asOf, null);
  const cash = await loadCashRec(supabase, rec.fundId, rec.periodEnd, asOf, null).catch(() => null);
  const outcome = `${recOutcome(rec, cash)} As of ${asOf}.`;
  const closeId = await ensureClose(supabase, rec, asOf);
  await setAttributes(supabase, closeId, { CLOSE_REC_NOTES: notes, CLOSE_REC_OUTCOME: outcome }, asOf);
  return { fund: rec.fundName, period: rec.periodLabel, closeId, outcome, replaced: Boolean(rec.closeNotes) };
}
