import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REVIEW_BATCH, proposalLine, reviewScope, reviewerTab, runStatusLine, type Reviewer, type ReviewerRun } from './dq-reviewer';

const rule = (code: string, severity: string, ids: string[]) => ({ ruleCode: code, ruleName: `${code} name`, severity, failingEntities: ids.map((id) => ({ id })) });

describe('data quality reviewer', () => {
  it('starts on the record on screen, then the open rule, then the most severe failures, then the type', () => {
    assert.deepEqual(reviewScope({ entityId: 'e1', entityName: 'Fund I' }).filters, { entityIds: ['e1'] });
    const open = reviewScope({ domainCode: 'FUND', openRule: rule('NAV_POSITIVE', 'LOW', ['a', 'b', 'a']) });
    assert.deepEqual(open.filters, { domainCode: 'FUND', entityIds: ['a', 'b'] });
    assert.match(open.focus, /NAV_POSITIVE/);
    const many = Array.from({ length: 30 }, (_, i) => `x${i}`);
    const worst = reviewScope({ rules: [rule('LOW_ONE', 'LOW', ['low']), rule('CRIT', 'CRITICAL', many)] });
    assert.equal(worst.filters.entityIds?.[0], 'x0');
    assert.equal(worst.filters.entityIds?.length, REVIEW_BATCH);
    assert.equal(worst.leftOut, 6);
    assert.deepEqual(reviewScope({ domainCode: 'LOAN', rules: [] }).filters, { domainCode: 'LOAN', limit: REVIEW_BATCH });
    assert.equal(reviewScope({ entityId: 'e1', question: '  why is NAV late ' }).focus, 'why is NAV late');
  });

  const run: ReviewerRun = { id: 'r', status: 'WAITING', createdAt: '2026-11-29', finishedAt: null, focus: null, recordCount: 3, summary: 'x', remediations: 2, ruleSuggestions: 1, confident: 1, waitingForReview: true, approvedByGrant: false, errorMessage: null, entityIds: ['a', 'b', 'c'], items: [] };

  it('says where a run stands and what it proposed', () => {
    assert.equal(runStatusLine(run), 'Waiting for your review');
    assert.equal(runStatusLine({ ...run, status: 'FAILED', errorMessage: 'No model key', waitingForReview: false }), 'Stopped: No model key');
    assert.equal(proposalLine(run), '2 fixes (1 confident) · 1 rule suggestion');
    assert.equal(proposalLine({ ...run, remediations: 0, ruleSuggestions: 0 }), 'No changes proposed');
  });

  it('tells the assistant nothing until it has loaded, then the story the card shows', () => {
    assert.equal(reviewerTab(null, null).data, null);
    const reviewer: Reviewer = { clientId: 'c', ready: true, workflowId: 'w', publishedVersion: 1, canManage: true, hasAgent: true, autoReview: null, runs: [run],
      suggestions: [{ id: 's', clientName: null, kind: 'CHANGE_RULE', ruleCode: 'R', ruleName: null, domainCode: null, attributeCode: null, ruleType: null, severity: 'HIGH', ruleExpression: null, ruleDescription: null, rationale: 'feeds leverage', evidence: [], sampled: 25, wouldFail: 2, status: 'OPEN', sourceRunId: null, decidedByName: null, decidedAt: null, decisionNote: null, updatedAt: '', canDecide: false, current: { ruleName: 'Rule R', severity: 'LOW', ruleExpression: 'x', active: true } }] };
    const data = reviewerTab(reviewer, reviewScope({ domainCode: 'FUND' })).data as Record<string, any>;
    assert.equal(data.openRuleSuggestions, 1);
    assert.deepEqual(data.ruleSuggestions[0], { kind: 'Change', rule: 'R', name: 'Rule R', proposedSeverity: 'HIGH', currentSeverity: 'LOW', proposedExpression: null, currentExpression: 'x', why: 'feeds leverage', triedOn: 25, wouldFail: 2 });
    assert.equal(data.recentRuns[0].status, 'Waiting for your review');
  });
});
