import type { Mailbox, MessageAttachment, MessageRead } from '../lib/message';

/**
 * Reads the open email from Outlook (read mode, Mailbox 1.8). Nothing here writes
 * to the mailbox: the add-in asks only for ReadItem.
 */

function asMailbox(value: Office.EmailAddressDetails | null | undefined): Mailbox | null {
  if (!value || !value.emailAddress) return null;
  return { address: value.emailAddress, name: value.displayName || null };
}

function bodyHtml(item: Office.MessageRead): Promise<string | null> {
  return new Promise((resolve) => {
    item.body.getAsync(Office.CoercionType.Html, (result) => {
      resolve(result.status === Office.AsyncResultStatus.Succeeded ? String(result.value || '') : null);
    });
  });
}

export function currentMessage(): Office.MessageRead | null {
  const item = Office.context.mailbox?.item as Office.MessageRead | undefined;
  return item && item.itemType === Office.MailboxEnums.ItemType.Message ? item : null;
}

export async function readMessage(item: Office.MessageRead): Promise<MessageRead> {
  const attachments: MessageAttachment[] = (item.attachments || [])
    .filter((a) => a.attachmentType === Office.MailboxEnums.AttachmentType.File)
    .map((a) => ({ id: a.id, name: a.name, contentType: a.contentType || null, size: a.size, inline: Boolean(a.isInline) }));
  return {
    internetMessageId: item.internetMessageId || item.itemId,
    conversationId: item.conversationId || null,
    subject: item.subject || '',
    sentAt: item.dateTimeCreated ? new Date(item.dateTimeCreated).toISOString() : null,
    from: asMailbox(item.from),
    to: (item.to || []).map(asMailbox).filter((m): m is Mailbox => Boolean(m)),
    cc: (item.cc || []).map(asMailbox).filter((m): m is Mailbox => Boolean(m)),
    bodyHtml: await bodyHtml(item),
    attachments,
  };
}

/** One attachment's bytes, as base64. */
export function attachmentBase64(item: Office.MessageRead, id: string): Promise<string> {
  return new Promise((resolve, reject) => {
    item.getAttachmentContentAsync(id, (result) => {
      if (result.status !== Office.AsyncResultStatus.Succeeded) { reject(new Error(result.error?.message || 'The file could not be read.')); return; }
      if (result.value.format !== Office.MailboxEnums.AttachmentContentFormat.Base64) { reject(new Error('Only files can be kept, not linked or embedded items.')); return; }
      resolve(result.value.content);
    });
  });
}
