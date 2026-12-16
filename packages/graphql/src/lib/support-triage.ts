/**
 * What the support agent may decide about a request, and the checks a decision
 * must pass before anything is written. Pure: the worker calls it, the database
 * function that applies a decision repeats the checks that matter there.
 *
 * Five outcomes, one per tool the agent ends with:
 *
 *   REPLY        answer with instructions                      -> status Answered
 *   ASK          the ask is ambiguous: ask the person           -> status Waiting on client
 *   ESCALATE     hand to the support team, with a summary       -> status In progress, agent steps back
 *   LOG_BUG      a defect: tell the person, queue it for engineering
 *   LOG_ENHANCEMENT  a wish: tell the person, queue it for engineering
 *
 * A bug or an enhancement becomes a work item. A work item is what the
 * engineering agent picks up. It never sees the client: the brief is written
 * for it, checked here for anything that names the client, and the item holds
 * no link back to the client's records. See docs/SUPPORT_AGENT.md.
 */

import { sanitizeSupportHtml, supportHtmlToText } from './support-html';

export const TRIAGE_OUTCOMES = ['REPLIED', 'ASKED', 'ESCALATED', 'BUG_LOGGED', 'ENHANCEMENT_LOGGED', 'FAILED', 'SKIPPED'] as const;
export type TriageOutcome = (typeof TRIAGE_OUTCOMES)[number];

export const WORK_KINDS = ['BUG', 'ENHANCEMENT'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** The tools that end a triage. The agent calls exactly one. */
export const DECISION_TOOLS = ['reply_to_client', 'ask_client', 'escalate_to_support', 'log_work_item'] as const;
export type DecisionTool = (typeof DECISION_TOOLS)[number];

export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Decision {
  outcome: Exclude<TriageOutcome, 'FAILED' | 'SKIPPED'>;
  /** What the person reads: cleaned HTML, and the same as plain text. */
  messageHtml: string;
  messageText: string;
  /** What staff read: why the agent decided this, and what it looked at. Never shown to the client. */
  summary: string;
  confidence: Confidence;
  /** Set when the outcome is a logged bug or enhancement. */
  workItem?: { kind: WorkKind; title: string; brief: string };
}

/** Who the request is for, so a brief can be held clear of them. */
export interface ClientIdentity {
  code: string;
  name: string;
  /** Other names that identify the client: fund and entity names the agent read for this request. */
  alsoNames?: string[];
}

export type Parsed = { ok: true; decision: Decision } | { ok: false; problem: string };

const MAX_HTML = 20_000;
const MAX_BRIEF = 8_000;
const MIN_REPLY_TEXT = 20;

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const REF = /\bSR-\d{3,}\b/i;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * What in a brief points back at the client: their name or code, any other name
 * given, an id, an email address, the request's own reference. The engineering
 * agent works in a public-shaped repository with no client credentials; a brief
 * that names a client or a record is the one place client data could cross.
 * Names shorter than three characters are not matched, as they would hit ordinary words.
 */
export function briefLeaks(brief: string, client: ClientIdentity): string[] {
  const found: string[] = [];
  const names = [client.code, client.name, ...(client.alsoNames ?? [])].map((name) => name.trim()).filter((name) => name.length >= 3);
  for (const name of names) {
    if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegex(name)}($|[^A-Za-z0-9])`, 'i').test(brief)) found.push(`the name "${name}"`);
  }
  if (UUID.test(brief)) found.push('a record id');
  if (EMAIL.test(brief)) found.push('an email address');
  if (REF.test(brief)) found.push('a support request reference');
  return found;
}

function cleanMessage(raw: unknown): { html: string; text: string } | { problem: string } {
  const source = text(raw);
  if (!source) return { problem: 'The message to the person is empty. Write it as HTML in `message_html`.' };
  if (source.length > MAX_HTML) return { problem: `The message is longer than ${MAX_HTML} characters. Shorten it.` };
  const html = sanitizeSupportHtml(source);
  const plain = supportHtmlToText(html);
  if (plain.length < MIN_REPLY_TEXT) return { problem: 'The message is too short to help the person. Say what you found and what to do next.' };
  return { html, text: plain };
}

function confidenceOf(value: unknown): Confidence {
  const upper = text(value).toUpperCase();
  return upper === 'HIGH' || upper === 'LOW' ? upper : 'MEDIUM';
}

/** Checks the call that ended a triage. A problem is told to the model, which tries again. */
export function parseDecision(tool: string, input: Record<string, unknown>, client: ClientIdentity): Parsed {
  if (!(DECISION_TOOLS as readonly string[]).includes(tool)) return { ok: false, problem: `"${tool}" does not end a triage.` };
  const message = cleanMessage(input.message_html);
  if ('problem' in message) return { ok: false, problem: message.problem };
  const summary = text(input.summary);
  if (summary.length < 10) return { ok: false, problem: 'Give `summary`: two or three sentences for the support team on what you looked at and why you decided this.' };
  const confidence = confidenceOf(input.confidence);
  const base = { messageHtml: message.html, messageText: message.text, summary: summary.slice(0, 4000), confidence };

  if (tool === 'reply_to_client') {
    if (confidence === 'LOW') {
      return { ok: false, problem: 'You are not confident enough to answer. Ask the person what you need (ask_client) or hand the request to the support team (escalate_to_support).' };
    }
    return { ok: true, decision: { outcome: 'REPLIED', ...base } };
  }

  if (tool === 'ask_client') {
    // A question that offers nothing to answer is not one. It must end in a question mark somewhere.
    if (!message.text.includes('?')) return { ok: false, problem: 'An ask_client message must contain the question itself, ending in a question mark.' };
    return { ok: true, decision: { outcome: 'ASKED', ...base } };
  }

  if (tool === 'escalate_to_support') {
    return { ok: true, decision: { outcome: 'ESCALATED', ...base } };
  }

  const kind = text(input.kind).toUpperCase();
  if (!(WORK_KINDS as readonly string[]).includes(kind)) return { ok: false, problem: '`kind` must be BUG or ENHANCEMENT.' };
  const title = text(input.title);
  const brief = text(input.engineering_brief);
  if (title.length < 8 || title.length > 140) return { ok: false, problem: '`title` must be 8 to 140 characters: what is wrong, or what is wanted, in one line.' };
  if (brief.length < 80) {
    return {
      ok: false,
      problem:
        kind === 'BUG'
          ? 'The engineering_brief is too thin. Give: the page and tab, the steps, what happens, what should happen, and what you saw that points to the cause. An engineer will work from it alone.'
          : 'The engineering_brief is too thin. Give: who is helped, what they want to do, what they do today, and what would be better. An engineer will work from it alone.',
    };
  }
  if (brief.length > MAX_BRIEF) return { ok: false, problem: `The engineering_brief is longer than ${MAX_BRIEF} characters. Shorten it.` };
  for (const field of [title, brief]) {
    const leaks = briefLeaks(field, client);
    if (leaks.length > 0) {
      return {
        ok: false,
        problem: `The title and engineering_brief go to an engineer who must not learn who the client is. Rewrite them without ${leaks.join(', ')}. Describe records by their kind and the shape of the problem ("a fund with two share classes"), and give example values only when invented.`,
      };
    }
  }
  return { ok: true, decision: { outcome: kind === 'BUG' ? 'BUG_LOGGED' : 'ENHANCEMENT_LOGGED', ...base, workItem: { kind: kind as WorkKind, title, brief } } };
}

/** The status a request takes after each outcome. */
export function statusAfter(outcome: TriageOutcome): 'ANSWERED' | 'WAITING_ON_CLIENT' | 'IN_PROGRESS' | 'FIX_IN_PROGRESS' | null {
  switch (outcome) {
    case 'REPLIED':
      return 'ANSWERED';
    case 'ASKED':
      return 'WAITING_ON_CLIENT';
    case 'ESCALATED':
      return 'IN_PROGRESS';
    case 'BUG_LOGGED':
    case 'ENHANCEMENT_LOGGED':
      return 'FIX_IN_PROGRESS';
    default:
      return null;
  }
}
