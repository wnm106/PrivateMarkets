import { mapSupportRequest, mapSupportSummary } from '@tapestrai/graphql/src/resolvers/support';
import { statusLabel, supportTabs, SUPPORT_KIND_LABELS } from '@tapestrai/graphql/src/lib/support-tabs';
import type { ToolRegistry } from '../lib/tool-registry';
import type { ToolDefinition } from '../lib/types';

/**
 * Support requests, read as the caller: their own, their client's with
 * support.manage, every client's for platform staff, or the client's for its
 * support agent account. Reading only. See docs/SUPPORT_REQUESTS.md.
 */

const listSupportRequests: ToolDefinition = {
  name: 'list_support_requests',
  description:
    "List the support requests the user can see, newest activity first: ref, title, client, status, priority, who filed it, unread, and any linked pull request. Call it when the user asks about their help requests or support tickets, or (for platform staff or the support agent) to see a client's queue. Filter by `status` (open, answered, resolved, ...) or `clientId`. Read one with read_support_request.",
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      clientId: { type: 'string', description: "Only this client's requests. Platform staff only; others see their own client anyway." },
      status: { type: 'string', description: 'Only requests with this status: OPEN, IN_PROGRESS, ANSWERED, WAITING_ON_CLIENT, FIX_IN_PROGRESS, RESOLVED or CLOSED.' },
      limit: { type: 'number', description: 'At most this many, newest first. Default 50.' },
    },
  },
  execute: async (args, supabase) => {
    const { data, error } = await supabase.rpc('support_requests_list', { p_client_id: typeof args.clientId === 'string' && args.clientId ? args.clientId : null });
    if (error) throw new Error(error.message);
    const wanted = typeof args.status === 'string' ? args.status.trim().toUpperCase() : '';
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 200) : 50;
    const rows = (Array.isArray(data) ? data : []).map(mapSupportSummary).filter((row) => !wanted || row.status === wanted);
    return {
      total: rows.length,
      requests: rows.slice(0, limit).map((row) => ({
        id: row.id,
        ref: row.ref,
        title: row.title,
        client: row.clientName,
        kind: SUPPORT_KIND_LABELS[row.kind] || row.kind,
        status: statusLabel(row.status),
        priority: row.priority,
        filedBy: row.requestedBy,
        mine: row.mine,
        unread: row.unread,
        replies: row.messageCount,
        lastActivity: row.lastMessageAt,
        pullRequest: row.prUrl,
      })),
    };
  },
};

const readSupportRequest: ToolDefinition = {
  name: 'read_support_request',
  description:
    'Read one support request as the Support page shows it: the Conversation tab (what was asked, every reply, the files) and the Details tab (status, priority, the page, tab and dates the person was on, any fix in progress). Pass `id`, or `ref` such as SR-00012. Answer from what it returns.',
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The request id, from list_support_requests.' },
      ref: { type: 'string', description: 'The request ref the user quotes, such as SR-00012.' },
    },
  },
  execute: async (args, supabase) => {
    let id = typeof args.id === 'string' ? args.id.trim() : '';
    const ref = typeof args.ref === 'string' ? args.ref.trim().toUpperCase() : '';
    if (!id && ref) {
      const { data, error } = await supabase.rpc('support_requests_list', { p_client_id: null });
      if (error) throw new Error(error.message);
      id = (Array.isArray(data) ? data : []).map(mapSupportSummary).find((row) => row.ref.toUpperCase() === ref)?.id || '';
    }
    if (!id) return { found: false, note: 'No support request the user can see has that id or ref. List them with list_support_requests.' };
    const { data, error } = await supabase.rpc('support_request_get', { p_id: id });
    if (error) {
      if ((error as { code?: string }).code === 'P0002') return { found: false, note: 'The user cannot see that support request, or it does not exist.' };
      throw new Error(error.message);
    }
    const request = mapSupportRequest((data || {}) as Record<string, unknown>);
    return { found: true, page: `/support?request=${request.id}`, tabs: supportTabs(request) };
  },
};

export function registerSupportTools(registry: ToolRegistry) {
  registry.registerTool(listSupportRequests);
  registry.registerTool(readSupportRequest);
}
