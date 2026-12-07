import type { ChatConversation } from './chat-history';
import type { SkillId, SkillState, SkillView } from '@tapestrai/mcp-server/src/lib/chat-skills';
import { authHeaders } from './reporting';
import { viewScopeHeaders } from './view-scope-pick';
import { splitLines, type ChatProgressEvent } from './chat-progress';

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  usage?: ChatUsage | null;
}

export interface ChatContext {
  page?: string;
  /** The address of the page on screen, so the assistant reads that page's training guide. */
  path?: string;
  /** The tab open on that page (its ?tab=), so the assistant knows which view "this" means. */
  openTab?: string;
  entityCode?: string;
  domainCode?: string;
  entityId?: string;
  attributeCode?: string;
  /** As-of date the user is browsing with. */
  asOfDate?: string;
  /** Knowledge date the user is browsing with: what was known by the end of that day, or an exact instant when a certification pins it. */
  knowledgeDate?: string;
  /** Set when a certified surface fixed the dates: what fixed them. */
  datesPinnedBy?: string;
  /**
   * Record or configuration on screen. A hint for the current turn; it does
   * not narrow which tools the assistant may call.
   */
  view?: {
    activity?: 'viewing' | 'editing' | 'creating';
    kind: string;
    label: string;
    summary?: string;
    id?: string;
    snapshot?: Record<string, unknown>;
  };
  toolContext?: 'entity-explorer' | 'entity-admin' | 'compliance' | 'data-quality' | 'workflow' | 'import' | 'lineage' | 'report-designer' | 'experience-designer' | 'general';
  /** Existing thread to append to; omit to let the server start a new one. */
  conversationId?: string;
  /** Stored attachment ids to send with this turn. */
  attachmentIds?: string[];
  /** Current report-designer draft, so the assistant can iterate on it. */
  designerDraft?: Record<string, any>;
  /** Guided skill to run. A designer sets this; otherwise the server infers it. */
  skill?: SkillId;
  /** Ledger from the previous turn, so the interview continues if it is not stored yet. */
  skillState?: SkillState | null;
}

export interface ChatResponse {
  text: string;
  toolCalls?: Array<{
    name: string;
    args: Record<string, any>;
  }>;
  /** Thread the turn was recorded in (absent for anonymous callers). */
  conversationId?: string | null;
  conversation?: ChatConversation | null;
  /** Guided skill ledger after this turn, when a skill is active. */
  skill?: SkillView | null;
  skillState?: SkillState | null;
  /** The model calls this turn made, for the person who asked. */
  usage?: ChatUsage | null;
  /** Outside changes the assistant asked for this turn, waiting for the person to confirm. */
  heldActions?: HeldActionView[];
}

/** A change the assistant asked for. It runs only if the person presses Confirm. */
export interface HeldActionView {
  id: string;
  kind?: 'external' | 'internal';
  /** The change in the person's words, when the tool words its own. */
  summary?: import('@tapestrai/mcp-server/src/lib/types').ChangeSummary;
  name: string;
  tool: string;
  serverName: string;
  args: Record<string, unknown>;
  expiresAt: string;
  token: string;
}

export interface ChatUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  costUsd: number;
  audits: Array<{
    id: string | null;
    model: string;
    activity: string;
    agent: string | null;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    costUsd: number;
    thinking: string;
    status: 'ok' | 'error';
  }>;
}

/**
 * Reads the chat route's JSON lines: each progress event goes to `onProgress`, and the
 * `result` line is the reply. Returns it as the plain response would have been read.
 */
async function readProgressStream(response: Response, onProgress: (event: ChatProgressEvent) => void): Promise<{ status: number; data: any }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: { status: number; data: any } | null = null;
  const read = (line: string) => {
    let event: ChatProgressEvent;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (event.type === 'result') result = { status: event.status, data: event.body ?? {} };
    else onProgress(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { lines, rest } = splitLines(buffer);
    buffer = rest;
    lines.forEach(read);
  }
  splitLines(`${buffer}${decoder.decode()}
`).lines.forEach(read);
  if (!result) throw new Error('The reply was cut off before it finished. Try again.');
  return result;
}

export async function sendGeminiMessage(
  messages: ChatMessage[],
  context?: ChatContext,
  /** Shows what the assistant is doing while it works. Asks the route to stream. */
  onProgress?: (event: ChatProgressEvent) => void,
): Promise<ChatResponse> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      // The assistant reads lists with this visit's scope, as the page does.
      ...viewScopeHeaders(),
    },
    body: JSON.stringify({
      messages,
      context,
      toolContext: context?.toolContext,
      conversationId: context?.conversationId,
      attachmentIds: context?.attachmentIds,
      designerDraft: context?.designerDraft,
      skill: context?.skill,
      skillState: context?.skillState,
      ...(onProgress ? { stream: true } : {}),
    }),
  });

  let data: any;
  let status = response.status;
  if (onProgress && response.ok && response.body && (response.headers.get('content-type') || '').includes('ndjson')) {
    ({ status, data } = await readProgressStream(response, onProgress));
  } else {
    const text = await response.text();
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      console.error('[Chat] Failed to parse response:', text);
      throw new Error(`Invalid response from server: ${response.status} ${response.statusText}`);
    }
  }

  if (status < 200 || status >= 300) {
    throw new Error(data.error || `API error: ${status}`);
  }

  return {
    text: data.text || 'No response received.',
    toolCalls: data.toolCalls,
    conversationId: data.conversationId ?? null,
    conversation: data.conversation ?? null,
    skill: data.skill ?? null,
    skillState: data.skillState ?? null,
    usage: data.usage ?? null,
    heldActions: Array.isArray(data.heldActions) ? data.heldActions : [],
  };
}

/** Runs a held change because the person confirmed it. Returns the text to show. */
export async function confirmHeldAction(token: string, conversationId?: string | null): Promise<{ ok: boolean; text: string }> {
  const response = await fetch('/api/chat/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ token, conversationId: conversationId ?? undefined }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `API error: ${response.status}`);
  return { ok: data.ok === true, text: String(data.text || '') };
}
