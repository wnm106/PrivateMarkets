import type { Context } from '../context';
import { agentsAtWork, runEntityIds, runIsMine } from '../lib/agent-work';

/**
 * Named agents: the standing definitions a workflow agent step can run as.
 * The table is reached only through the agent_* functions. The worker reads
 * the one a step names when the step runs.
 */

type Row = Record<string, any>;

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter(Boolean) : [];
}

export function agentFailure(error: unknown, code: string): MutationError {
  const raw = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const pgCode = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  const field = /code/i.test(raw) ? 'code' : /name/i.test(raw) ? 'name' : /activity/i.test(raw) ? 'activityCodes' : /domain/i.test(raw) ? 'domainCodes' : null;
  return {
    field,
    message: raw || 'The request failed.',
    code: pgCode === '42501' ? 'FORBIDDEN' : pgCode === 'P0002' ? 'NOT_FOUND' : pgCode === '23505' ? 'DUPLICATE' : pgCode === '22023' ? 'VALIDATION' : code,
  };
}

/** How many runs of each status are read for the home page. Older ones are still on the Workflows page. */
const ACTIVE_RUNS_PER_STATUS = 6;
/** A finished run stays on the home page this long, and at most this many are shown. */
const FINISHED_WINDOW_MS = 24 * 60 * 60 * 1000;
const FINISHED_SHOWN = 5;

export function mapAgent(row: Row) {
  return {
    id: row.id,
    clientId: row.client_id || null,
    code: row.agent_code || '',
    name: row.agent_name || row.agent_code || '',
    description: row.description || null,
    charter: row.charter || '',
    activityCodes: strings(row.activity_codes),
    activityNames: strings(row.activity_names),
    domainCodes: strings(row.domain_codes),
    toolNames: strings(row.tool_names),
    isActive: row.is_active !== false,
    isShared: row.is_shared === true || !row.client_id,
    canManage: row.can_manage === true,
    updatedAt: row.updated_at || null,
  };
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(value: unknown): number | null {
  return value === null || value === undefined || value === '' ? null : num(value);
}

/** An autonomy grant from agent_grant_view, or null. */
export function mapGrant(row: unknown) {
  if (!row || typeof row !== 'object') return null;
  const raw = row as Row;
  if (!raw.id) return null;
  return {
    id: String(raw.id),
    clientId: String(raw.clientId),
    agentCode: String(raw.agentCode || ''),
    toolNames: strings(raw.toolNames),
    minDecisions: num(raw.minDecisions),
    minApprovalRate: num(raw.minApprovalRate),
    windowDays: num(raw.windowDays),
    maxChanges: num(raw.maxChanges),
    note: raw.note || null,
    grantedBy: String(raw.grantedBy || ''),
    grantedByName: raw.grantedByName || null,
    grantedAt: raw.grantedAt,
    revokedAt: raw.revokedAt || null,
    revokeReason: raw.revokeReason || null,
    blocker: raw.blocker || null,
  };
}

/** The track record from agent_track_record. Counts and verdicts are the database's; nothing is worked out here. */
export function mapTrackRecord(row: unknown) {
  const raw = (row && typeof row === 'object' ? row : {}) as Row;
  const totals = (raw.totals || {}) as Row;
  return {
    clientId: String(raw.clientId || ''),
    agentCode: String(raw.agentCode || ''),
    days: num(raw.days),
    tools: (Array.isArray(raw.tools) ? raw.tools : []).map((tool: Row) => ({
      tool: String(tool.tool || ''),
      decided: num(tool.decided),
      approved: num(tool.approved),
      edited: num(tool.edited),
      rejected: num(tool.rejected),
      byGrant: num(tool.byGrant),
      approvalRate: numOrNull(tool.approvalRate),
      lastRejectedAt: tool.lastRejectedAt || null,
      earned: tool.earned === true,
      earnedReason: tool.earnedReason || null,
    })),
    totals: {
      decided: num(totals.decided),
      approved: num(totals.approved),
      edited: num(totals.edited),
      rejected: num(totals.rejected),
      byGrant: num(totals.byGrant),
      reviews: num(totals.reviews),
    },
    recentCorrections: (Array.isArray(raw.recentCorrections) ? raw.recentCorrections : []).map((item: Row) => ({
      reviewId: String(item.reviewId),
      runId: String(item.runId),
      decidedAt: item.decidedAt || null,
      tool: String(item.tool || ''),
      target: String(item.target || ''),
      summary: String(item.summary || ''),
      outcome: item.outcome === 'EDITED' ? 'EDITED' : 'REJECTED',
      note: item.note || null,
      decidedByName: item.decidedByName || null,
    })),
    grant: mapGrant(raw.grant),
    canGrant: raw.canGrant === true,
  };
}

export const agentResolvers = {
  Query: {
    agentTrackRecord: async (_: unknown, args: { clientId: string; agentCode: string; days?: number | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('agent_track_record', { p_client_id: args.clientId, p_agent_code: args.agentCode, p_days: args.days ?? 90 });
      if (error) throw error;
      return mapTrackRecord(data);
    },

    agents: async (_: unknown, args: { clientId?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('agents_list', { p_client_id: args.clientId || null });
      if (error) throw error;
      return ((data as Row[] | null) || []).map(mapAgent);
    },

    /**
     * The workflow runs in flight and the standing of each agent. Read from
     * the runs themselves. A source that cannot be read drops out instead of
     * failing the whole answer: someone who cannot see runs still sees the roster.
     */
    agentsAtWork: async (_: unknown, args: { mine?: boolean | null }, context: Context) => {
      const lists = await Promise.all(
        ['RUNNING', 'QUEUED', 'WAITING'].map((status) => context.supabase.rpc('workflow_runs_list', { p_workflow_id: null, p_status: status, p_limit: ACTIVE_RUNS_PER_STATUS })),
      );
      const ids = lists.flatMap((result) => (result.error ? [] : ((result.data as Row[] | null) || []).map((row) => String(row.id))));
      const finishedLists = await Promise.all(
        ['SUCCEEDED', 'FAILED'].map((status) => context.supabase.rpc('workflow_runs_list', { p_workflow_id: null, p_status: status, p_limit: FINISHED_SHOWN * 2 })),
      );
      const since = Date.now() - FINISHED_WINDOW_MS;
      // A list row says who started the run and what it was started on, which is enough to decide whose it is.
      let finishedRows = finishedLists
        .flatMap((result) => (result.error ? [] : (result.data as Row[] | null) || []))
        .filter((row) => typeof row.finished_at === 'string' && Date.parse(row.finished_at) >= since);
      const [runs, roster] = await Promise.all([
        Promise.all(ids.map((id) => context.supabase.rpc('workflow_run_get', { p_run_id: id }))),
        context.supabase.rpc('agents_list', { p_client_id: null }),
      ]);
      // A client's own agent takes the place of the shared one with the same code.
      const byCode = new Map<string, ReturnType<typeof mapAgent>>();
      for (const agent of roster.error ? [] : ((roster.data as Row[] | null) || []).map(mapAgent)) {
        const seen = byCode.get(agent.code);
        if (!seen || (seen.isShared && !agent.isShared)) byCode.set(agent.code, agent);
      }
      let active = runs.flatMap((result) => (result.error || !result.data ? [] : [result.data as Row]));
      if (args.mine === true) {
        // A run is the caller's when they started it, or it works on or proposes changes to records in their universe.
        const wanted = [...new Set([...active, ...finishedRows].flatMap(runEntityIds))];
        const [mineIds, reviewIds] = await Promise.all([
          wanted.length > 0 ? context.supabase.rpc('universe_entities', { p_entity_ids: wanted }) : Promise.resolve({ data: [], error: null }),
          context.supabase.rpc('universe_review_ids'),
        ]);
        const entities = new Set<string>(mineIds.error ? [] : ((mineIds.data as string[] | null) || []).map(String));
        const reviews = new Set<string>(reviewIds.error ? [] : ((reviewIds.data as string[] | null) || []).map(String));
        active = active.filter((run) => runIsMine(run, context.user?.id || null, entities, reviews));
        finishedRows = finishedRows.filter((run) => runIsMine(run, context.user?.id || null, entities, reviews));
      }
      const newest = finishedRows.sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at))).slice(0, FINISHED_SHOWN);
      const finished = await Promise.all(newest.map((row) => context.supabase.rpc('workflow_run_get', { p_run_id: row.id })));
      return agentsAtWork(
        active,
        [...byCode.values()],
        finished.flatMap((result) => (result.error || !result.data ? [] : [result.data as Row])),
      );
    },
  },

  Mutation: {
    saveAgent: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      const code = String(input.code || '').trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{1,59}$/.test(code)) {
        return { agent: null, errors: [{ field: 'code', message: 'The code starts with a letter and uses letters, digits, and underscores.', code: 'VALIDATION' }] };
      }
      if (!String(input.name || '').trim()) {
        return { agent: null, errors: [{ field: 'name', message: 'Give the agent a name.', code: 'VALIDATION' }] };
      }
      try {
        const { data, error } = await context.supabase.rpc('agent_save', {
          p_id: input.id || null,
          p_client_id: input.clientId || null,
          p_code: code,
          p_name: String(input.name).trim(),
          p_description: input.description || null,
          p_charter: String(input.charter || ''),
          p_activities: strings(input.activityCodes),
          p_domains: strings(input.domainCodes),
          p_tools: strings(input.toolNames),
          p_is_active: input.isActive !== false,
        });
        if (error) throw error;
        return { agent: mapAgent(data as Row), errors: [] };
      } catch (error) {
        return { agent: null, errors: [agentFailure(error, 'SAVE_FAILED')] };
      }
    },

    grantAgentAutonomy: async (_: unknown, args: { input: Row }, context: Context) => {
      const input = args.input;
      const tools = strings(input.toolNames);
      if (tools.length === 0) return { grant: null, errors: [{ field: 'toolNames', message: 'Choose at least one kind of change.', code: 'VALIDATION' }] };
      const { data, error } = await context.supabase.rpc('agent_autonomy_grant', {
        p_client_id: input.clientId,
        p_agent_code: String(input.agentCode || ''),
        p_tools: tools,
        p_min_decisions: input.minDecisions ?? 20,
        p_min_approval_rate: input.minApprovalRate ?? 0.95,
        p_window_days: input.windowDays ?? 90,
        p_max_changes: input.maxChanges ?? 25,
        p_note: input.note || null,
      });
      if (error) return { grant: null, errors: [agentFailure(error, 'GRANT_FAILED')] };
      return { grant: mapGrant(data), errors: [] };
    },

    revokeAgentAutonomy: async (_: unknown, args: { clientId: string; agentCode: string; reason?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('agent_autonomy_revoke', { p_client_id: args.clientId, p_agent_code: args.agentCode, p_reason: args.reason || null });
      if (error) return { grant: null, errors: [agentFailure(error, 'REVOKE_FAILED')] };
      return { grant: mapGrant(data), errors: [] };
    },

    deleteAgent: async (_: unknown, args: { id: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('agent_delete', { p_id: args.id });
      if (error) return { success: false, errors: [agentFailure(error, 'DELETE_FAILED')] };
      if (data !== true) return { success: false, errors: [{ field: 'id', message: 'That agent was not found.', code: 'NOT_FOUND' }] };
      return { success: true, errors: [] };
    },
  },
};
