/**
 * The email as the add-in reads it from Outlook, and the publish request built from it.
 * Kept free of Office so it can be tested on its own.
 */

export interface Mailbox { address: string; name?: string | null }

export interface MessageAttachment {
  id: string;
  name: string;
  contentType: string | null;
  size: number;
  inline: boolean;
}

export interface MessageRead {
  internetMessageId: string;
  conversationId: string | null;
  subject: string;
  sentAt: string | null;
  from: Mailbox | null;
  to: Mailbox[];
  cc: Mailbox[];
  bodyHtml: string | null;
  attachments: MessageAttachment[];
}

/** One address on the email, as the CRM knows it (crmMatchAddresses). */
export interface AddressMatch {
  address: string;
  contactId: string | null;
  contactName: string | null;
  companyId: string | null;
  companyName: string | null;
  internal: boolean;
  staged: boolean;
  dismissed: boolean;
}

/** A record the person tags the email to beyond the people on it. */
export interface TaggedRecord { id: string; name: string; domain: string }

export interface PublishChoices {
  /** Addresses left off: not recorded on the email, not tagged and not staged. */
  leftOff: Set<string>;
  tags: TaggedRecord[];
  private: boolean;
  /** Attachment ids to keep with the email. */
  attachments: Set<string>;
}

/** The largest file the CRM keeps (crm-mail bucket limit). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export function normalAddress(address: string | null | undefined): string {
  return String(address || '').trim().toLowerCase();
}

/** Every address on the email, once each, from first. */
export function addressesOf(message: Pick<MessageRead, 'from' | 'to' | 'cc'>): string[] {
  const all = [message.from, ...message.to, ...message.cc].filter((m): m is Mailbox => Boolean(m && m.address));
  return [...new Set(all.map((m) => normalAddress(m.address)).filter(Boolean))];
}

/** The display name for an address: the CRM's person, else the name on the email, else the address. */
export function displayName(message: Pick<MessageRead, 'from' | 'to' | 'cc'>, match: AddressMatch): string {
  if (match.contactName) return match.contactName;
  const seen = [message.from, ...message.to, ...message.cc].find((m) => m && normalAddress(m.address) === match.address);
  return (seen?.name && seen.name.trim() && normalAddress(seen.name) !== match.address) ? seen.name.trim() : match.address;
}

/** How the CRM will treat an address when the email is published. */
export function addressOutcome(match: AddressMatch): { label: string; tone: 'known' | 'new' | 'ours' | 'plain'; note: string } {
  if (match.internal) return { label: 'Ours', tone: 'ours', note: 'One of our own people: recorded on the email, not tagged as a contact.' };
  if (match.contactId) return { label: 'In the CRM', tone: 'known', note: match.companyName ? `Tagged, with ${match.companyName}.` : 'Tagged. They have no company yet.' };
  if (match.dismissed) return { label: 'Dismissed', tone: 'plain', note: 'Dismissed before: recorded on the email, not staged again.' };
  if (match.staged) return { label: 'Staged', tone: 'new', note: 'Already waiting for review in Staged contacts.' };
  return { label: 'New', tone: 'new', note: match.companyName ? `Staged for review, with a guess of ${match.companyName} from the domain.` : 'Staged for review in the CRM\'s Staged contacts.' };
}

/** Attachments worth keeping by default: real files, not images placed in the body, within the size limit. */
export function defaultAttachments(attachments: MessageAttachment[]): Set<string> {
  return new Set(attachments.filter((a) => !a.inline && a.size <= MAX_ATTACHMENT_BYTES).map((a) => a.id));
}

/** Strip the body to text, for the CRM's search and the activity list. */
export function htmlToText(html: string | null | undefined): string {
  return String(html || '')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The crmPublishEmail input, without file contents (added by the caller as they are read). */
export function publishInput(message: MessageRead, choices: PublishChoices) {
  const keep = (m: Mailbox | null) => Boolean(m && m.address && !choices.leftOff.has(normalAddress(m.address)));
  const box = (m: Mailbox) => ({ address: normalAddress(m.address), name: m.name && m.name.trim() ? m.name.trim() : null });
  return {
    internetMessageId: message.internetMessageId,
    conversationId: message.conversationId,
    subject: message.subject || '(no subject)',
    sentAt: message.sentAt,
    from: message.from && keep(message.from) ? box(message.from) : null,
    to: message.to.filter(keep).map(box),
    cc: message.cc.filter(keep).map(box),
    bodyHtml: message.bodyHtml,
    bodyText: htmlToText(message.bodyHtml),
    tags: [...new Set(choices.tags.map((t) => t.id))],
    private: choices.private,
  };
}
