/**
 * What each tab of a support request shows, as a story the assistant reads.
 * The Support page publishes these, and the assistant's support tools build the
 * same tabs from the same request, so the two never disagree. No React here.
 * See docs/SUPPORT_REQUESTS.md.
 */

export interface SupportMessageView {
  authorKind: string;
  authorName?: string | null;
  mine?: boolean;
  body: string;
  createdAt?: string | null;
}

export interface SupportAttachmentView {
  fileName: string;
  contentType?: string | null;
  sizeBytes?: number | null;
  uploadedBy?: string | null;
  createdAt?: string | null;
}

export interface SupportRequestView {
  ref: string;
  clientName: string;
  title: string;
  body: string;
  kind: string;
  status: string;
  priority: string;
  requestedBy?: string | null;
  pagePath?: string | null;
  pageTab?: string | null;
  asOfDate?: string | null;
  knowledgeDate?: string | null;
  prUrl?: string | null;
  createdAt?: string | null;
  lastMessageAt?: string | null;
  messages: SupportMessageView[];
  attachments: SupportAttachmentView[];
}

export const SUPPORT_TAB_INFO = {
  conversation: {
    label: 'Conversation',
    purpose: 'What was asked and every reply on this support request, oldest first, with the files attached.',
    howToRead:
      'Each message says who wrote it: someone in the client, platform support (staff) or the support agent. The status changes as people reply: a reply from support marks it Answered, a reply from the client reopens it.',
  },
  details: {
    label: 'Details',
    purpose: 'Where this support request stands and where the person was when they asked: status, priority, the page, tab and dates, and any fix in progress.',
    howToRead:
      'The page, tab, As Of and Knowledge dates are what the person had open when they filed the request, so a figure they quote was read at those dates. A linked pull request is a code fix under way.',
  },
} as const;

export type SupportTabKey = keyof typeof SUPPORT_TAB_INFO;

export const SUPPORT_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  ANSWERED: 'Answered',
  WAITING_ON_CLIENT: 'Waiting on client',
  FIX_IN_PROGRESS: 'Fix in progress',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

export const SUPPORT_KIND_LABELS: Record<string, string> = {
  QUESTION: 'How do I…',
  PROBLEM: 'Something is wrong',
  DATA: 'A figure or record looks wrong',
  REQUEST: 'A feature request',
};

export const SUPPORT_PRIORITY_LABELS: Record<string, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };

export const AUTHOR_LABELS: Record<string, string> = { PERSON: 'Client', STAFF: 'Support', AGENT: 'Support agent' };

export function statusLabel(status: string): string {
  return SUPPORT_STATUS_LABELS[status] || status;
}

const MESSAGE_CAP = 60;

/** Every tab's published entry for one request, or every tab with data null while it loads. */
export function supportTabs(request: SupportRequestView | null) {
  const conversation = !request
    ? null
    : {
        request: request.ref,
        title: request.title,
        asked: { by: request.requestedBy || 'Someone', what: request.body || '(no description)', on: request.createdAt || null },
        replies: request.messages.length,
        messages: request.messages.slice(-MESSAGE_CAP).map((message) => ({
          from: `${message.authorName || 'Someone'} (${AUTHOR_LABELS[message.authorKind] || message.authorKind})`,
          on: message.createdAt || null,
          text: message.body.length > 1500 ? `${message.body.slice(0, 1500)}…` : message.body,
        })),
        earlierMessagesLeftOut: Math.max(0, request.messages.length - MESSAGE_CAP),
        files: request.attachments.map((file) => ({
          name: file.fileName,
          type: file.contentType || null,
          kilobytes: file.sizeBytes == null ? null : Math.round(file.sizeBytes / 1024),
          from: file.uploadedBy || null,
        })),
      };
  const details = !request
    ? null
    : {
        request: request.ref,
        client: request.clientName,
        status: statusLabel(request.status),
        priority: SUPPORT_PRIORITY_LABELS[request.priority] || request.priority,
        kind: SUPPORT_KIND_LABELS[request.kind] || request.kind,
        filedBy: request.requestedBy || null,
        filedOn: request.createdAt || null,
        lastActivity: request.lastMessageAt || null,
        wasOn: { page: request.pagePath || null, tab: request.pageTab || null, asOfDate: request.asOfDate || null, knowledgeDate: request.knowledgeDate || null },
        fix: request.prUrl ? { pullRequest: request.prUrl } : null,
      };
  return {
    conversation: { ...SUPPORT_TAB_INFO.conversation, data: conversation },
    details: { ...SUPPORT_TAB_INFO.details, data: details },
  };
}
