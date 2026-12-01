/**
 * @ mentions in the assistant's message box. Typing @ searches entities, attributes and
 * the client's people; each pick is written into the message as a token,
 * `@[Label](kind:id)`, so it is stored with the turn and shows again when the thread
 * is reopened. The chat route reads the tokens in the newest question and tells the
 * assistant to research each one before it answers.
 */

export type MentionKind = 'entity' | 'attribute' | 'user';

export interface ChatMention {
  kind: MentionKind;
  /** Entity id, attribute code, or user id. */
  id: string;
  /** What the person picked: the record's name, the field's name, the person's name. */
  label: string;
  /** Entity type: the record's type, or the type the field is on. */
  domainCode?: string | null;
  domainName?: string | null;
  /** Email for a person, data type for a field. */
  detail?: string | null;
}

const KINDS: MentionKind[] = ['entity', 'attribute', 'user'];

/** Labels and ids go between brackets and parentheses, so those characters are left out. */
function clean(value: string, max: number): string {
  return String(value || '').replace(/[[\]()\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Domain and detail ride after the id, separated by a pipe: `entity:<id>|FUND|Fund`. */
export function mentionToken(mention: ChatMention): string {
  const extra = [mention.domainCode, mention.domainName, mention.detail].map((part) => clean(String(part ?? ''), 80).replace(/\|/g, ' '));
  while (extra.length && !extra[extra.length - 1]) extra.pop();
  const ref = [clean(mention.id, 120).replace(/\|/g, ' '), ...extra].join('|');
  return `@[${clean(mention.label, 120)}](${mention.kind}:${ref})`;
}

const TOKEN = /@\[([^\]\n]{1,120})\]\((entity|attribute|user):([^)\n]{1,400})\)/g;

export type MessagePart = { kind: 'text'; text: string } | { kind: 'mention'; mention: ChatMention };

/** A message split into plain text and mentions, in order. */
export function splitMentions(text: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  for (const match of String(text || '').matchAll(TOKEN)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) });
    const [id, domainCode, domainName, detail] = match[3].split('|');
    parts.push({
      kind: 'mention',
      mention: {
        kind: match[2] as MentionKind,
        id: id.trim(),
        label: match[1].trim(),
        domainCode: domainCode?.trim() || null,
        domainName: domainName?.trim() || null,
        detail: detail?.trim() || null,
      },
    });
    last = at + match[0].length;
  }
  if (last < String(text || '').length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

/** The distinct mentions in a message, in the order they were written. */
export function parseMentions(text: string): ChatMention[] {
  const seen = new Set<string>();
  const out: ChatMention[] = [];
  for (const part of splitMentions(text)) {
    if (part.kind !== 'mention') continue;
    const key = `${part.mention.kind}:${part.mention.id.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part.mention);
  }
  return out;
}

/** The message as a person reads it: each token shown as @Label. */
export function mentionPlainText(text: string): string {
  return splitMentions(text).map((part) => (part.kind === 'text' ? part.text : `@${part.mention.label}`)).join('');
}

/**
 * The box shows `@Label` while the person types; sending swaps each picked label still
 * in the text for its token. A pick whose `@Label` was deleted is dropped. Longer
 * labels are swapped first so "@Fund II" is not caught by "@Fund".
 */
export function encodeMentions(text: string, picked: ChatMention[]): { text: string; mentions: ChatMention[] } {
  const ordered = [...picked].sort((a, b) => b.label.length - a.label.length);
  const slots: string[] = [];
  let out = text;
  const kept: ChatMention[] = [];
  for (const mention of ordered) {
    const needle = `@${mention.label}`;
    if (!out.includes(needle)) continue;
    const slot = `\u0000${slots.length}\u0000`;
    slots.push(mentionToken(mention));
    out = out.split(needle).join(slot);
    kept.push(mention);
  }
  out = out.replace(/\u0000(\d+)\u0000/g, (_, index) => slots[Number(index)]);
  const order = new Map(picked.map((mention, index) => [mention, index]));
  kept.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return { text: out, mentions: kept };
}

/** Picks still in the box: those whose `@Label` the person has not deleted. */
export function mentionsStillInText(text: string, picked: ChatMention[]): ChatMention[] {
  return picked.filter((mention) => text.includes(`@${mention.label}`));
}

/** The query being typed after an @ at the caret, or null when the caret is not in one. */
export function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  // An @ inside a word (an email address) does not start a mention.
  if (at > 0 && !/\s|[(\[{"']/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 60 || /[\n@]/.test(query) || /\s{2}/.test(query)) return null;
  return { start: at, query };
}

export const MENTION_KIND_LABEL: Record<MentionKind, string> = {
  entity: 'Entity',
  attribute: 'Attribute',
  user: 'Person',
};

function describe(mention: ChatMention): string {
  const type = mention.domainName || mention.domainCode;
  if (mention.kind === 'entity') {
    return `- Entity "${mention.label}"${type ? ` (${type})` : ''}, entityId ${mention.id}. Research this record: read it with get_entity (entityId ${mention.id}) for its values and relationships, and get_field_lineage for where a value comes from when that matters to the question.`;
  }
  if (mention.kind === 'attribute') {
    return `- Attribute "${mention.label}", attributeCode ${mention.id}${type ? `, on ${type}` : ''}${mention.detail ? `, ${mention.detail}` : ''}. Research this field: read its definition with get_attribute_metadata (attributeCodes ["${mention.id}"]) and where it is used with get_attribute_usage, and read its values with query_data when the question is about figures.`;
  }
  return `- Person "${mention.label}"${mention.detail ? ` <${mention.detail}>` : ''}, userId ${mention.id}, a member of this client. Research what the data you can read shows about them: records, tasks, reviews or changes that name them. If no tool you have reads that, say so plainly rather than guessing.`;
}

/** Instructions for the newest question's mentions, appended to the system prompt. Empty when there are none. */
export function mentionResearchBlock(mentions: ChatMention[]): string {
  const valid = mentions.filter((mention) => KINDS.includes(mention.kind) && mention.id && mention.label).slice(0, 12);
  if (!valid.length) return '';
  const together = valid.length > 1
    ? '\nThey were named together, so the question is about how they relate: an attribute named with an entity means that field on that record; a person named with a record means their part in it. Research each one, then answer about them together.'
    : '';
  return `\n\n## Named in this question\nThe user picked these with @ in their message (shown in it as @[Label](kind:id)). Treat each as exactly the thing they mean, by its id, not a search on its name. Before you answer, research each one with your tools as described; if a tool named here is not available to you, use the closest one you have.${together}\n${valid.map(describe).join('\n')}\nIn your answer, call each one by its label, never by the token.`;
}
