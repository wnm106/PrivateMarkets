/**
 * Support requests on the page: the queries, the shapes they return, how a
 * file is uploaded to a request, and how the list is grouped in the tree.
 * What each tab tells the assistant is in
 * packages/graphql/src/lib/support-tabs.ts. See docs/SUPPORT_REQUESTS.md.
 */

import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { supabaseBrowserClient } from '@/lib/supabase-browser';

export interface SupportSummary {
  id: string;
  ref: string;
  clientId: string;
  clientName: string;
  title: string;
  kind: string;
  status: string;
  priority: string;
  requestedBy: string | null;
  mine: boolean;
  createdAt: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  unread: boolean;
  prUrl: string | null;
}

export interface SupportAttachment {
  id: string;
  messageId: string | null;
  storagePath: string;
  fileName: string;
  contentType: string | null;
  sizeBytes: number | null;
  uploadedBy: string | null;
  createdAt: string | null;
}

export interface SupportMessage {
  id: string;
  authorKind: string;
  authorName: string | null;
  mine: boolean;
  body: string;
  /** The message as cleaned HTML, when it was written formatted (the support agent). */
  bodyHtml: string | null;
  createdAt: string | null;
}

export interface SupportTriage {
  id: string;
  outcome: string | null;
  status: string;
  summary: string | null;
  confidence: string | null;
  workItemRef: string | null;
  workItemKind: string | null;
  workItemStatus: string | null;
  issueUrl: string | null;
  filesRead: Array<{ fileName: string; how: string; bytes: number | null; note: string | null }>;
  startedAt: string | null;
}

export interface SupportRequest extends SupportSummary {
  body: string;
  pagePath: string | null;
  pageTab: string | null;
  asOfDate: string | null;
  knowledgeDate: string | null;
  isStaff: boolean;
  canReply: boolean;
  agentMode: 'AUTO' | 'HUMAN';
  messages: SupportMessage[];
  attachments: SupportAttachment[];
  triage: SupportTriage[];
}

const SUMMARY_FIELDS = 'id ref clientId clientName title kind status priority requestedBy mine createdAt lastMessageAt messageCount unread prUrl';

export const SUPPORT_LIST_QUERY = `query SupportRequests($clientId: ID) { supportRequests(clientId: $clientId) { ${SUMMARY_FIELDS} } }`;

export const SUPPORT_REQUEST_QUERY = `query SupportRequest($id: ID!) {
  supportRequest(id: $id) {
    ${SUMMARY_FIELDS} body pagePath pageTab asOfDate knowledgeDate isStaff canReply agentMode
    messages { id authorKind authorName mine body bodyHtml createdAt }
    attachments { id messageId storagePath fileName contentType sizeBytes uploadedBy createdAt }
    triage { id outcome status summary confidence workItemRef workItemKind workItemStatus issueUrl filesRead startedAt }
  }
}`;

export const SUPPORT_UNREAD_QUERY = `query SupportUnread { supportUnreadCount }`;

const CREATE_MUTATION = `mutation CreateSupportRequest($input: CreateSupportRequestInput!) {
  createSupportRequest(input: $input) { id ref errors { message } }
}`;
const MESSAGE_MUTATION = `mutation AddSupportMessage($requestId: ID!, $body: String!) {
  addSupportMessage(requestId: $requestId, body: $body) { id errors { message } }
}`;
const UPDATE_MUTATION = `mutation UpdateSupportRequest($id: ID!, $status: String, $priority: String, $prUrl: String) {
  updateSupportRequest(id: $id, status: $status, priority: $priority, prUrl: $prUrl) { success errors { message } }
}`;
const AGENT_MODE_MUTATION = `mutation SetSupportAgentMode($id: ID!, $mode: String!) {
  setSupportAgentMode(id: $id, mode: $mode) { success errors { message } }
}`;
const ATTACH_MUTATION = `mutation AddSupportAttachment($requestId: ID!, $storagePath: String!, $fileName: String!, $contentType: String, $sizeBytes: Float, $messageId: ID) {
  addSupportAttachment(requestId: $requestId, storagePath: $storagePath, fileName: $fileName, contentType: $contentType, sizeBytes: $sizeBytes, messageId: $messageId) { id errors { message } }
}`;
const READ_MUTATION = `mutation MarkSupportRead($id: ID!) { markSupportRequestRead(id: $id) { success } }`;

/** Raised on window when a request changes, so the sidebar count refreshes. */
export const SUPPORT_CHANGED_EVENT = 'tapestrai:support-changed';

export function announceSupportChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));
}

type Failure = { message: string };

function firstError(errors: Failure[] | undefined | null, fallback: string | null | undefined): string | null {
  return errors?.[0]?.message || fallback || null;
}

export interface NewSupportRequest {
  title: string;
  body: string;
  kind: string;
  priority: string;
  clientId?: string | null;
  pagePath?: string | null;
  pageTab?: string | null;
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

export async function createSupportRequest(input: NewSupportRequest): Promise<{ id: string | null; ref: string | null; error: string | null }> {
  const result = await graphqlMutation<{ createSupportRequest: { id: string | null; ref: string | null; errors: Failure[] } }>(CREATE_MUTATION, { input });
  const out = result.data?.createSupportRequest;
  const error = firstError(out?.errors, result.error?.message);
  return { id: error ? null : out?.id || null, ref: out?.ref || null, error };
}

export async function addSupportMessage(requestId: string, body: string): Promise<{ id: string | null; error: string | null }> {
  const result = await graphqlMutation<{ addSupportMessage: { id: string | null; errors: Failure[] } }>(MESSAGE_MUTATION, { requestId, body });
  const out = result.data?.addSupportMessage;
  const error = firstError(out?.errors, result.error?.message);
  return { id: error ? null : out?.id || null, error };
}

export async function updateSupportRequest(id: string, change: { status?: string; priority?: string; prUrl?: string }): Promise<string | null> {
  const result = await graphqlMutation<{ updateSupportRequest: { success: boolean; errors: Failure[] } }>(UPDATE_MUTATION, { id, ...change });
  return firstError(result.data?.updateSupportRequest?.errors, result.error?.message);
}

/** Platform staff take a request from the support agent (HUMAN) or hand it back (AUTO). */
export async function setSupportAgentMode(id: string, mode: 'AUTO' | 'HUMAN'): Promise<string | null> {
  const result = await graphqlMutation<{ setSupportAgentMode: { success: boolean; errors: Failure[] } }>(AGENT_MODE_MUTATION, { id, mode });
  return firstError(result.data?.setSupportAgentMode?.errors, result.error?.message);
}

export async function markSupportRead(id: string): Promise<void> {
  await graphqlMutation(READ_MUTATION, { id });
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** A file name safe for a storage path: letters, digits, dot, dash and underscore. */
export function storageFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(-120) || 'file';
}

/** Uploads files to a request's folder and records each. Returns the names that failed, with why. */
export async function uploadSupportFiles(
  request: { id: string; clientId: string },
  files: File[],
  messageId: string | null = null,
): Promise<string[]> {
  const failed: string[] = [];
  const storage = supabaseBrowserClient().storage.from('support');
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      failed.push(`${file.name} (larger than 20 MB)`);
      continue;
    }
    const path = `${request.clientId}/${request.id}/${crypto.randomUUID().slice(0, 8)}-${storageFileName(file.name)}`;
    const uploaded = await storage.upload(path, file, { contentType: file.type || undefined, upsert: false });
    if (uploaded.error) {
      failed.push(`${file.name} (${uploaded.error.message})`);
      continue;
    }
    const recorded = await graphqlMutation<{ addSupportAttachment: { id: string | null; errors: Failure[] } }>(ATTACH_MUTATION, {
      requestId: request.id,
      storagePath: path,
      fileName: file.name,
      contentType: file.type || null,
      sizeBytes: file.size,
      messageId,
    });
    const error = firstError(recorded.data?.addSupportAttachment?.errors, recorded.error?.message);
    if (error) failed.push(`${file.name} (${error})`);
  }
  return failed;
}

/** A link to open a file, good for a minute. */
export async function supportFileLink(storagePath: string): Promise<string | null> {
  const { data } = await supabaseBrowserClient().storage.from('support').createSignedUrl(storagePath, 60);
  return data?.signedUrl || null;
}

export async function loadSupportList(clientId?: string | null): Promise<{ rows: SupportSummary[]; error: string | null }> {
  const result = await graphqlQuery<{ supportRequests: SupportSummary[] }>(SUPPORT_LIST_QUERY, { clientId: clientId || null }, 'network-only');
  return { rows: result.data?.supportRequests || [], error: result.error ? result.error.message || 'Support requests could not be loaded.' : null };
}

export async function loadSupportRequest(id: string): Promise<{ request: SupportRequest | null; error: string | null }> {
  const result = await graphqlQuery<{ supportRequest: SupportRequest | null }>(SUPPORT_REQUEST_QUERY, { id }, 'network-only');
  if (result.error) return { request: null, error: result.error.message || 'The request could not be loaded.' };
  return { request: result.data?.supportRequest || null, error: result.data?.supportRequest ? null : 'There is no such request, or you cannot see it.' };
}

/** The tree's groups: where a request stands, in the order a person works them. */
export const STATUS_GROUPS: Array<{ key: string; label: string; statuses: string[] }> = [
  { key: 'open', label: 'Open', statuses: ['OPEN', 'IN_PROGRESS'] },
  { key: 'answered', label: 'Answered', statuses: ['ANSWERED', 'WAITING_ON_CLIENT'] },
  { key: 'fixing', label: 'Fix in progress', statuses: ['FIX_IN_PROGRESS'] },
  { key: 'done', label: 'Resolved and closed', statuses: ['RESOLVED', 'CLOSED'] },
];

export function groupByStatus(rows: SupportSummary[]): Array<{ key: string; label: string; rows: SupportSummary[] }> {
  return STATUS_GROUPS.map((group) => ({ key: group.key, label: group.label, rows: rows.filter((row) => group.statuses.includes(row.status)) }));
}

export function groupByClient(rows: SupportSummary[]): Array<{ clientId: string; clientName: string; rows: SupportSummary[]; unread: number; open: number }> {
  const byClient = new Map<string, { clientId: string; clientName: string; rows: SupportSummary[]; unread: number; open: number }>();
  for (const row of rows) {
    const entry = byClient.get(row.clientId) || { clientId: row.clientId, clientName: row.clientName, rows: [], unread: 0, open: 0 };
    entry.rows.push(row);
    if (row.unread) entry.unread += 1;
    if (!['RESOLVED', 'CLOSED'].includes(row.status)) entry.open += 1;
    byClient.set(row.clientId, entry);
  }
  return [...byClient.values()].sort((a, b) => a.clientName.localeCompare(b.clientName));
}

export function formatWhen(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSize(bytes: number | null | undefined): string {
  if (bytes == null) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
