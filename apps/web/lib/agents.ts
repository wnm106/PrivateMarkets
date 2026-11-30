/**
 * Named agents: the standing definitions a workflow agent step can run as.
 * The queries, and the pure helpers the Agents page and the step editor use.
 */

export interface Agent {
  id: string;
  clientId: string | null;
  code: string;
  name: string;
  description: string | null;
  charter: string;
  activityCodes: string[];
  activityNames: string[];
  domainCodes: string[];
  toolNames: string[];
  isActive: boolean;
  isShared: boolean;
  canManage: boolean;
  updatedAt: string | null;
}

export const AGENT_FIELDS = `id clientId code name description charter activityCodes activityNames domainCodes toolNames isActive isShared canManage updatedAt`;

export const AGENTS_QUERY = `query Agents($clientId: ID) { agents(clientId: $clientId) { ${AGENT_FIELDS} } }`;

export const AGENTS_ADMIN_QUERY = `
  query AgentsAdmin {
    agents { ${AGENT_FIELDS} }
    responsibilityChoices { clientId activities }
    domainTypes { domainCode domainName isActive }
  }
`;

export const SAVE_AGENT = `
  mutation SaveAgent($input: SaveAgentInput!) {
    saveAgent(input: $input) { agent { ${AGENT_FIELDS} } errors { field message code } }
  }
`;

export const DELETE_AGENT = `mutation DeleteAgent($id: ID!) { deleteAgent(id: $id) { success errors { field message code } } }`;

export interface AgentDraft {
  id: string | null;
  clientId: string | null;
  code: string;
  name: string;
  description: string;
  charter: string;
  activityCodes: string[];
  domainCodes: string[];
  toolNames: string[];
  isActive: boolean;
}

export function emptyAgentDraft(clientId: string | null): AgentDraft {
  return { id: null, clientId, code: '', name: '', description: '', charter: '', activityCodes: [], domainCodes: [], toolNames: [], isActive: true };
}

/** A draft that edits an agent, or copies a shared one for a client (same code, so it takes the shared one's place there). */
export function draftFromAgent(agent: Agent, copyToClient?: string | null): AgentDraft {
  const copy = copyToClient !== undefined;
  return {
    id: copy ? null : agent.id,
    clientId: copy ? copyToClient : agent.clientId,
    code: agent.code,
    name: agent.name,
    description: agent.description || '',
    charter: agent.charter,
    activityCodes: [...agent.activityCodes],
    domainCodes: [...agent.domainCodes],
    toolNames: [...agent.toolNames],
    isActive: agent.isActive,
  };
}

/** A code from a name: "Cash matcher" becomes CASH_MATCHER. */
export function agentCodeFromName(name: string): string {
  const code = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return /^[A-Z]/.test(code) ? code : code ? `A_${code}`.slice(0, 60) : '';
}

/** Why a draft cannot be saved yet, or null when it can. */
export function agentDraftProblem(draft: AgentDraft): string | null {
  if (!draft.name.trim()) return 'Give the agent a name.';
  // People and the assistant (list_agents) find an agent by what it does, so every agent says.
  if (!draft.description.trim()) return 'Say what the agent does in one sentence, so people and the assistant can find it.';
  if (!/^[A-Z][A-Z0-9_]{1,59}$/.test(draft.code.trim().toUpperCase())) return 'The code starts with a letter and uses letters, digits, and underscores.';
  return null;
}

export function agentDraftInput(draft: AgentDraft) {
  return {
    id: draft.id,
    clientId: draft.clientId,
    code: draft.code.trim().toUpperCase(),
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    charter: draft.charter.trim(),
    activityCodes: draft.activityCodes,
    domainCodes: draft.domainCodes,
    toolNames: draft.toolNames,
    isActive: draft.isActive,
  };
}

/**
 * The agents a step in this client can run as. A client's own agent takes the
 * place of the shared one with the same code. Switched-off agents are left out
 * unless one is the step's current choice.
 */
export function agentChoices(agents: readonly Agent[], clientId: string | null, current = ''): Agent[] {
  const byCode = new Map<string, Agent>();
  for (const agent of agents) {
    if (!agent.isShared && agent.clientId !== clientId) continue;
    const seen = byCode.get(agent.code);
    if (!seen || (seen.isShared && !agent.isShared)) byCode.set(agent.code, agent);
  }
  return [...byCode.values()].filter((agent) => agent.isActive || agent.code === current).sort((a, b) => a.name.localeCompare(b.name));
}

/** What an agent is limited to, in a few words. */
export function agentScopeLabel(agent: Pick<Agent, 'domainCodes' | 'toolNames'>, isReadTool: (name: string) => boolean): string {
  const reads = agent.toolNames.filter(isReadTool).length;
  const proposes = agent.toolNames.length - reads;
  const tools = agent.toolNames.length === 0 ? 'any tool the step allows' : `${reads} read tool${reads === 1 ? '' : 's'}, ${proposes === 0 ? 'proposes nothing' : `${proposes} kind${proposes === 1 ? '' : 's'} of change`}`;
  const domains = agent.domainCodes.length === 0 ? 'any domain' : agent.domainCodes.join(', ');
  return `${tools} · ${domains}`;
}

// ---------------------------------------------------------------------------
// Track record and autonomy
// ---------------------------------------------------------------------------

/** How people decided an agent's changes made with one tool. Counted by the database (agent_track_record). */
export interface AgentToolRecord {
  tool: string;
  decided: number;
  approved: number;
  edited: number;
  rejected: number;
  byGrant: number;
  approvalRate: number | null;
  lastRejectedAt: string | null;
  earned: boolean;
  /** Why it is or is not earned, from the database. */
  earnedReason?: string | null;
}

export interface AgentCorrection {
  reviewId: string;
  runId: string;
  decidedAt: string | null;
  tool: string;
  target: string;
  summary: string;
  outcome: 'EDITED' | 'REJECTED';
  note: string | null;
  decidedByName: string | null;
}

export interface AgentAutonomyGrant {
  id: string;
  clientId: string;
  agentCode: string;
  toolNames: string[];
  minDecisions: number;
  minApprovalRate: number;
  windowDays: number;
  maxChanges: number;
  note: string | null;
  grantedBy: string;
  grantedByName: string | null;
  grantedAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  blocker: string | null;
}

export interface AgentTrackRecord {
  clientId: string;
  agentCode: string;
  days: number;
  tools: AgentToolRecord[];
  totals: { decided: number; approved: number; edited: number; rejected: number; byGrant: number; reviews: number };
  recentCorrections: AgentCorrection[];
  grant: AgentAutonomyGrant | null;
  canGrant: boolean;
}

const GRANT_FIELDS = 'id clientId agentCode toolNames minDecisions minApprovalRate windowDays maxChanges note grantedBy grantedByName grantedAt revokedAt revokeReason blocker';

export const AGENT_TRACK_RECORD_QUERY = `
  query AgentTrackRecord($clientId: ID!, $agentCode: String!, $days: Int) {
    agentTrackRecord(clientId: $clientId, agentCode: $agentCode, days: $days) {
      clientId agentCode days canGrant
      tools { tool decided approved edited rejected byGrant approvalRate lastRejectedAt earned earnedReason }
      totals { decided approved edited rejected byGrant reviews }
      recentCorrections { reviewId runId decidedAt tool target summary outcome note decidedByName }
      grant { ${GRANT_FIELDS} }
    }
  }
`;

export const GRANT_AGENT_AUTONOMY = `
  mutation GrantAgentAutonomy($input: GrantAgentAutonomyInput!) {
    grantAgentAutonomy(input: $input) { grant { ${GRANT_FIELDS} } errors { field message code } }
  }
`;

export const REVOKE_AGENT_AUTONOMY = `
  mutation RevokeAgentAutonomy($clientId: ID!, $agentCode: String!, $reason: String) {
    revokeAgentAutonomy(clientId: $clientId, agentCode: $agentCode, reason: $reason) { grant { ${GRANT_FIELDS} } errors { field message code } }
  }
`;

/** A share from 0 to 1 as a percentage a person reads: "95%", "90.5%", or "–" when there is none. */
export function percent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '–';
  const value = Math.round(rate * 1000) / 10;
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)}%`;
}

export interface AutonomyDraft {
  toolNames: string[];
  minDecisions: number;
  minApprovalRatePercent: number;
  windowDays: number;
  maxChanges: number;
  note: string;
}

/**
 * The form a person starts from: the standing grant when there is one, or else
 * the kinds of change the agent has already earned, with the default thresholds.
 */
export function autonomyDraftFrom(record: AgentTrackRecord): AutonomyDraft {
  const grant = record.grant;
  if (grant) {
    return {
      toolNames: [...grant.toolNames],
      minDecisions: grant.minDecisions,
      minApprovalRatePercent: Math.round(grant.minApprovalRate * 1000) / 10,
      windowDays: grant.windowDays,
      maxChanges: grant.maxChanges,
      note: grant.note || '',
    };
  }
  return {
    toolNames: record.tools.filter((tool) => tool.earned && !tool.tool.startsWith('delete_')).map((tool) => tool.tool),
    minDecisions: 20,
    minApprovalRatePercent: 95,
    windowDays: 90,
    maxChanges: 25,
    note: '',
  };
}

/** Why a draft grant cannot be saved, or null when it can. The database checks again. */
export function autonomyDraftProblem(draft: AutonomyDraft): string | null {
  if (draft.toolNames.length === 0) return 'Choose at least one kind of change.';
  if (draft.toolNames.some((tool) => tool.startsWith('delete_'))) return 'A deletion always goes to a person.';
  if (!Number.isInteger(draft.minDecisions) || draft.minDecisions < 5 || draft.minDecisions > 1000) return 'Decided changes must be a whole number from 5 to 1,000.';
  if (!(draft.minApprovalRatePercent >= 50 && draft.minApprovalRatePercent <= 100)) return 'The approval rate must be from 50% to 100%.';
  if (!Number.isInteger(draft.windowDays) || draft.windowDays < 7 || draft.windowDays > 730) return 'The window must be from 7 to 730 days.';
  if (!Number.isInteger(draft.maxChanges) || draft.maxChanges < 1 || draft.maxChanges > 500) return 'Changes per review must be from 1 to 500.';
  return null;
}

export function autonomyDraftInput(clientId: string, agentCode: string, draft: AutonomyDraft) {
  return {
    clientId,
    agentCode,
    toolNames: draft.toolNames,
    minDecisions: draft.minDecisions,
    minApprovalRate: Math.round(draft.minApprovalRatePercent * 10) / 1000,
    windowDays: draft.windowDays,
    maxChanges: draft.maxChanges,
    note: draft.note.trim() || null,
  };
}

/** One line for an agent's standing: how often people approved it, and what it may do alone. */
export function trackRecordLine(record: AgentTrackRecord): string {
  const { decided, approved, edited, rejected, byGrant } = record.totals;
  if (decided === 0 && byGrant === 0) return `No changes decided in the last ${record.days} days.`;
  const parts = [`${approved} of ${decided} changes approved as proposed (${percent(decided ? approved / decided : null)})`];
  if (edited > 0) parts.push(`${edited} edited`);
  if (rejected > 0) parts.push(`${rejected} rejected`);
  let line = `${parts.join(', ')} in the last ${record.days} days.`;
  if (byGrant > 0) line += ` ${byGrant} more approved by its autonomy grant.`;
  return line;
}

/** A reviewer's note as a standing rule for the charter, saying where it came from. */
export function charterLine(note: string, target: string): string {
  const text = note.trim().replace(/\s+/g, ' ');
  return `- From a reviewer${target ? ` (on ${target})` : ''}: ${/[.!?]$/.test(text) ? text : `${text}.`}`;
}
