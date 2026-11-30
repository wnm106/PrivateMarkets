import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  agentChoices,
  agentCodeFromName,
  agentDraftInput,
  agentDraftProblem,
  agentScopeLabel,
  autonomyDraftFrom,
  autonomyDraftInput,
  autonomyDraftProblem,
  charterLine,
  draftFromAgent,
  emptyAgentDraft,
  percent,
  trackRecordLine,
  type Agent,
  type AgentTrackRecord,
} from './agents';

function agent(patch: Partial<Agent>): Agent {
  return {
    id: 'a-1',
    clientId: null,
    code: 'STEWARD',
    name: 'Steward',
    description: null,
    charter: '',
    activityCodes: [],
    activityNames: [],
    domainCodes: [],
    toolNames: [],
    isActive: true,
    isShared: true,
    canManage: false,
    updatedAt: null,
    ...patch,
  };
}

const isRead = (name: string) => name.startsWith('get_');

describe('agents', () => {
  it('makes a code from a name', () => {
    assert.equal(agentCodeFromName('Cash matcher'), 'CASH_MATCHER');
    assert.equal(agentCodeFromName('  3rd-party reader '), 'A_3RD_PARTY_READER');
    assert.equal(agentCodeFromName('!!'), '');
  });

  it('checks a draft and builds its input', () => {
    const draft = emptyAgentDraft('c-1');
    assert.match(agentDraftProblem(draft) || '', /name/);
    draft.name = ' Cash matcher ';
    assert.match(agentDraftProblem(draft) || '', /what the agent does/);
    draft.description = ' Matches bank lines to expected cash. ';
    assert.match(agentDraftProblem(draft) || '', /code/);
    draft.code = 'cash_matcher';
    assert.equal(agentDraftProblem(draft), null);
    assert.deepEqual(agentDraftInput(draft), {
      id: null,
      clientId: 'c-1',
      code: 'CASH_MATCHER',
      name: 'Cash matcher',
      description: 'Matches bank lines to expected cash.',
      charter: '',
      activityCodes: [],
      domainCodes: [],
      toolNames: [],
      isActive: true,
    });
  });

  it('copies a shared agent for a client under the same code', () => {
    const shared = agent({ toolNames: ['get_entity'] });
    assert.equal(draftFromAgent(shared).id, 'a-1');
    const copy = draftFromAgent(shared, 'c-1');
    assert.equal(copy.id, null);
    assert.equal(copy.clientId, 'c-1');
    assert.equal(copy.code, 'STEWARD');
    copy.toolNames.push('get_dq_summary');
    assert.deepEqual(shared.toolNames, ['get_entity']);
  });

  it('offers a client its own agent in place of the shared one', () => {
    const list = [
      agent({}),
      agent({ id: 'a-2', clientId: 'c-1', isShared: false, name: 'Our steward' }),
      agent({ id: 'a-3', clientId: 'c-2', isShared: false, name: 'Their steward' }),
      agent({ id: 'a-4', code: 'READER', name: 'Reader', isActive: false }),
      agent({ id: 'a-5', code: 'ANALYST', name: 'Analyst' }),
    ];
    assert.deepEqual(agentChoices(list, 'c-1').map((entry) => entry.id), ['a-5', 'a-2']);
    assert.deepEqual(agentChoices(list, null).map((entry) => entry.id), ['a-5', 'a-1']);
    assert.deepEqual(agentChoices(list, 'c-1', 'READER').map((entry) => entry.id), ['a-5', 'a-2', 'a-4']);
  });

  it('says what an agent is limited to', () => {
    assert.equal(agentScopeLabel(agent({}), isRead), 'any tool the step allows · any domain');
    assert.equal(agentScopeLabel(agent({ toolNames: ['get_entity'], domainCodes: ['FUND'] }), isRead), '1 read tool, proposes nothing · FUND');
    assert.equal(agentScopeLabel(agent({ toolNames: ['get_entity', 'get_x', 'create_entity'] }), isRead), '2 read tools, 1 kind of change · any domain');
  });
});

describe('agent track record and autonomy', () => {
  const record: AgentTrackRecord = {
    clientId: 'c1',
    agentCode: 'FIXER',
    days: 90,
    tools: [
      { tool: 'set_attribute_value', decided: 40, approved: 39, edited: 1, rejected: 0, byGrant: 3, approvalRate: 0.975, lastRejectedAt: null, earned: true },
      { tool: 'create_entity', decided: 6, approved: 4, edited: 0, rejected: 2, byGrant: 0, approvalRate: 0.6667, lastRejectedAt: '2026-11-01', earned: false },
      { tool: 'delete_entity', decided: 30, approved: 30, edited: 0, rejected: 0, byGrant: 0, approvalRate: 1, lastRejectedAt: null, earned: true },
    ],
    totals: { decided: 76, approved: 73, edited: 1, rejected: 2, byGrant: 3, reviews: 50 },
    recentCorrections: [],
    grant: null,
    canGrant: true,
  };

  it('writes a share as a percentage', () => {
    assert.equal(percent(0.95), '95%');
    assert.equal(percent(0.905), '90.5%');
    assert.equal(percent(null), '–');
  });

  it('starts a grant from what the agent has earned, never a deletion', () => {
    const draft = autonomyDraftFrom(record);
    assert.deepEqual(draft.toolNames, ['set_attribute_value']);
    assert.equal(draft.minApprovalRatePercent, 95);
    assert.equal(autonomyDraftProblem(draft), null);
    assert.equal(autonomyDraftProblem({ ...draft, toolNames: ['delete_entity'] }), 'A deletion always goes to a person.');
    assert.equal(autonomyDraftProblem({ ...draft, minDecisions: 2 }), 'Decided changes must be a whole number from 5 to 1,000.');
    assert.deepEqual(autonomyDraftInput('c1', 'FIXER', { ...draft, minApprovalRatePercent: 97.5, note: '  ' }), {
      clientId: 'c1', agentCode: 'FIXER', toolNames: ['set_attribute_value'], minDecisions: 20, minApprovalRate: 0.975, windowDays: 90, maxChanges: 25, note: null,
    });
  });

  it('starts from the standing grant when there is one', () => {
    const grant = { id: 'g', clientId: 'c1', agentCode: 'FIXER', toolNames: ['create_entity'], minDecisions: 30, minApprovalRate: 0.98, windowDays: 60, maxChanges: 10, note: 'n', grantedBy: 'u', grantedByName: 'Ada', grantedAt: '2026-11-01', revokedAt: null, revokeReason: null, blocker: null };
    assert.deepEqual(autonomyDraftFrom({ ...record, grant }), { toolNames: ['create_entity'], minDecisions: 30, minApprovalRatePercent: 98, windowDays: 60, maxChanges: 10, note: 'n' });
  });

  it('says how the agent stands in a line', () => {
    assert.equal(trackRecordLine(record), '73 of 76 changes approved as proposed (96.1%), 1 edited, 2 rejected in the last 90 days. 3 more approved by its autonomy grant.');
    assert.equal(trackRecordLine({ ...record, totals: { decided: 0, approved: 0, edited: 0, rejected: 0, byGrant: 0, reviews: 0 } }), 'No changes decided in the last 90 days.');
  });

  it('writes a reviewer\'s note as a charter line that says where it came from', () => {
    assert.equal(charterLine('  Maturity comes from the agent bank   notice ', 'HSCF2'), '- From a reviewer (on HSCF2): Maturity comes from the agent bank notice.');
    assert.equal(charterLine('Use the administrator\'s sector!', ''), '- From a reviewer: Use the administrator\'s sector!');
  });
});
