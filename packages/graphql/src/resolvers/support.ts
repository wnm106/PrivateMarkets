import type { Context } from '../context';

/**
 * Support requests: a client's questions and problems and the conversation on
 * each. Everything goes through the support_* database functions, which decide
 * who sees what (the filer, the client's support managers, platform staff).
 * See docs/SUPPORT_REQUESTS.md.
 */

type Row = Record<string, any>;

function mutationError(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The request failed.';
  const pg = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message, code: pg === '42501' ? 'FORBIDDEN' : pg === 'P0002' ? 'NOT_FOUND' : pg === '22023' ? 'VALIDATION' : 'SUPPORT_FAILED' };
}

function list(value: unknown): Row[] {
  return Array.isArray(value) ? (value as Row[]) : [];
}

export function mapSupportSummary(row: Row) {
  return {
    id: String(row.id),
    ref: String(row.ref || ''),
    clientId: String(row.clientId || ''),
    clientName: String(row.clientName || ''),
    title: String(row.title || ''),
    kind: String(row.kind || 'QUESTION'),
    status: String(row.status || 'OPEN'),
    priority: String(row.priority || 'NORMAL'),
    requestedBy: row.requestedBy || null,
    mine: row.mine === true,
    createdAt: row.createdAt || null,
    lastMessageAt: row.lastMessageAt || null,
    messageCount: Number(row.messageCount || 0),
    unread: row.unread === true,
    prUrl: row.prUrl || null,
  };
}

export function mapSupportRequest(row: Row) {
  return {
    ...mapSupportSummary(row),
    body: String(row.body || ''),
    pagePath: row.pagePath || null,
    pageTab: row.pageTab || null,
    asOfDate: row.asOfDate || null,
    knowledgeDate: row.knowledgeDate || null,
    isStaff: row.isStaff === true,
    canReply: row.canReply === true,
    agentMode: row.agentMode === 'HUMAN' ? 'HUMAN' : 'AUTO',
    triage: list(row.triage).map((pass) => ({
      id: String(pass.id),
      outcome: pass.outcome || null,
      status: String(pass.status || 'DONE'),
      summary: pass.summary || null,
      confidence: pass.confidence || null,
      workItemRef: pass.workItemRef || null,
      workItemKind: pass.workItemKind || null,
      workItemStatus: pass.workItemStatus || null,
      issueUrl: pass.issueUrl || null,
      filesRead: Array.isArray(pass.filesRead) ? pass.filesRead : [],
      startedAt: pass.startedAt || null,
    })),
    messages: list(row.messages).map((message) => ({
      id: String(message.id),
      authorKind: String(message.authorKind || 'PERSON'),
      authorName: message.authorName || null,
      mine: message.mine === true,
      body: String(message.body || ''),
      bodyHtml: message.bodyHtml || null,
      createdAt: message.createdAt || null,
    })),
    attachments: list(row.attachments).map((file) => ({
      id: String(file.id),
      messageId: file.messageId || null,
      storagePath: String(file.storagePath || ''),
      fileName: String(file.fileName || 'file'),
      contentType: file.contentType || null,
      sizeBytes: file.sizeBytes == null ? null : Number(file.sizeBytes),
      uploadedBy: file.uploadedBy || null,
      createdAt: file.createdAt || null,
    })),
  };
}

export const supportResolvers = {
  Query: {
    supportRequests: async (_: unknown, args: { clientId?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('support_requests_list', { p_client_id: args.clientId || null });
      if (error) throw error;
      return list(data).map(mapSupportSummary);
    },
    supportRequest: async (_: unknown, args: { id: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('support_request_get', { p_id: args.id });
      if (error) {
        if ((error as { code?: string }).code === 'P0002') return null;
        throw error;
      }
      return data ? mapSupportRequest(data as Row) : null;
    },
    supportUnreadCount: async (_: unknown, __: unknown, context: Context) => {
      const { data, error } = await context.supabase.rpc('support_unread_count');
      if (error) return 0;
      return Number(data || 0);
    },
  },
  Mutation: {
    createSupportRequest: async (
      _: unknown,
      { input }: { input: { title: string; body?: string | null; kind?: string | null; priority?: string | null; clientId?: string | null; pagePath?: string | null; pageTab?: string | null; asOfDate?: string | null; knowledgeDate?: string | null } },
      context: Context,
    ) => {
      const { data, error } = await context.supabase.rpc('support_request_create', {
        p_title: input.title,
        p_body: input.body || '',
        p_kind: input.kind || 'QUESTION',
        p_priority: input.priority || 'NORMAL',
        p_client_id: input.clientId || null,
        p_page_path: input.pagePath || null,
        p_page_tab: input.pageTab || null,
        p_as_of_date: input.asOfDate || null,
        p_knowledge_date: input.knowledgeDate || null,
      });
      if (error) return { id: null, ref: null, errors: [mutationError(error)] };
      const row = (data || {}) as Row;
      return { id: row.id || null, ref: row.ref || null, errors: [] };
    },
    addSupportMessage: async (_: unknown, args: { requestId: string; body: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('support_message_add', { p_request_id: args.requestId, p_body: args.body });
      if (error) return { id: null, errors: [mutationError(error)] };
      return { id: data ? String(data) : null, errors: [] };
    },
    updateSupportRequest: async (
      _: unknown,
      args: { id: string; status?: string | null; priority?: string | null; prUrl?: string | null },
      context: Context,
    ) => {
      const { error } = await context.supabase.rpc('support_request_update', {
        p_id: args.id,
        p_status: args.status ?? null,
        p_priority: args.priority ?? null,
        p_pr_url: args.prUrl ?? null,
      });
      return error ? { success: false, errors: [mutationError(error)] } : { success: true, errors: [] };
    },
    setSupportAgentMode: async (_: unknown, args: { id: string; mode: string }, context: Context) => {
      const { error } = await context.supabase.rpc('support_request_agent_mode', { p_id: args.id, p_mode: args.mode });
      return error ? { success: false, errors: [mutationError(error)] } : { success: true, errors: [] };
    },
    addSupportAttachment: async (
      _: unknown,
      args: { requestId: string; storagePath: string; fileName: string; contentType?: string | null; sizeBytes?: number | null; messageId?: string | null },
      context: Context,
    ) => {
      const { data, error } = await context.supabase.rpc('support_attachment_add', {
        p_request_id: args.requestId,
        p_storage_path: args.storagePath,
        p_file_name: args.fileName,
        p_content_type: args.contentType || null,
        p_size_bytes: args.sizeBytes ?? null,
        p_message_id: args.messageId || null,
      });
      if (error) return { id: null, errors: [mutationError(error)] };
      return { id: data ? String(data) : null, errors: [] };
    },
    markSupportRequestRead: async (_: unknown, args: { id: string }, context: Context) => {
      const { error } = await context.supabase.rpc('support_mark_read', { p_id: args.id });
      return error ? { success: false, errors: [mutationError(error)] } : { success: true, errors: [] };
    },
  },
};
