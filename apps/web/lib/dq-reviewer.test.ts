import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REVIEW_BATCH, defaultPick, passLeftOut, passLine, passStateLine, pickedLine, proposalLine, reviewScope, reviewerTab, runStatusLine, type FullPass, type PassPreview, type Reviewer, type ReviewerRun, type ReviewPlan } from './dq-reviewer';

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
    const reviewer: Reviewer = { clientId: 'c', ready: true, workflowId: 'w', publishedVersion: 1, canManage: true, hasAgent: true, autoReview: null, runs: [run], fullPass: null, openReviews: [], openItems: [],
      suggestions: [{ id: 's', clientName: null, kind: 'CHANGE_RULE', ruleCode: 'R', ruleName: null, domainCode: null, attributeCode: null, ruleType: null, severity: 'HIGH', ruleExpression: null, ruleDescription: null, rationale: 'feeds leverage', evidence: [], sampled: 25, wouldFail: 2, status: 'OPEN', sourceRunId: null, decidedByName: null, decidedAt: null, decisionNote: null, updatedAt: '', canDecide: false, current: { ruleName: 'Rule R', severity: 'LOW', ruleExpression: 'x', active: true } }] };
    const data = reviewerTab(reviewer, reviewScope({ domainCode: 'FUND' })).data as Record<string, any>;
    assert.equal(data.openRuleSuggestions, 1);
    assert.deepEqual(data.ruleSuggestions[0], { kind: 'Change', rule: 'Rule R', name: 'Rule R', proposedSeverity: 'HIGH', currentSeverity: 'LOW', proposedExpression: null, currentExpression: 'x', why: 'feeds leverage', triedOn: 25, wouldFail: 2 });
    assert.equal(data.recentRuns[0].status, 'Waiting for your review');
  });
});

describe('the review plan on the card', () => {
  const group = (key: string, records: number, ruleCode: string | null = null) => ({ key, kind: (ruleCode ? 'RULE' : 'MISSING') as 'RULE' | 'MISSING', domainCode: 'POSITION', label: key, ruleCode, ruleName: ruleCode, severity: null, attributeCode: null, attributeName: null, records, checked: 852, values: [], usedBy: 0, readBy: [], impact: records, why: '' });
  const plan: ReviewPlan = {
    groups: [group('a', 759), group('b', 62, 'COST'), group('c', 58, 'MV'), group('d', 7), group('e', 1), group('f', 1)],
    totalGroups: 6, totalRecords: 888, defaultGroups: 5, maxGroups: 12, costPerRun: [0.25, 0.35, 0.45, 0.55, 0.65], fullPass: { groups: 6, records: 888, runs: 1, cost: 0.75 },
  };

  it('ticks the open rule group, else the groups worth most', () => {
    assert.deepEqual(defaultPick(plan, 'cost'), ['b']);
    assert.deepEqual(defaultPick(plan, null), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(defaultPick(null), []);
  });

  it('says what the picked groups cover and roughly what a run costs', () => {
    assert.deepEqual(pickedLine(plan, ['a', 'b']), { label: '2 groups, 821 records', records: 821, cost: 0.35 });
    assert.deepEqual(pickedLine(plan, []), { label: 'no groups', records: 0, cost: null });
  });
});

describe('a full pass on the card', () => {
  const pass: FullPass = {
    id: 'p', startedAt: '2026-12-16T03:00:00Z', plannedRuns: 3, groups: 26, queued: 1, running: 0, waiting: 1, done: 1, stopped: 0, groupsReviewed: 24, finished: false,
    runs: [{ id: 'a', run: 1, groups: 12, state: 'DONE' }, { id: 'b', run: 2, groups: 12, state: 'WAITING' }, { id: 'c', run: 3, groups: 2, state: 'QUEUED' }],
  };

  it('says how far a pass has got, and tells the assistant', () => {
    assert.equal(passLine(pass), '24 of 26 groups reviewed, 1 of 3 runs still going, 1 waiting for your review');
    assert.equal(passStateLine('WAITING'), 'Waiting for your review');
    const reviewer = { clientId: 'c', ready: true, workflowId: 'w', publishedVersion: 1, canManage: true, hasAgent: true, autoReview: null, runs: [], fullPass: pass, openReviews: [], openItems: [], suggestions: [] } as Reviewer;
    const data = reviewerTab(reviewer, null).data as Record<string, any>;
    assert.equal(data.fullPass.progress, passLine(pass));
    assert.deepEqual(data.fullPass.runs[2], { run: 3, groups: 2, status: 'Waiting to start' });
  });

  it('says what a pass leaves out', () => {
    const preview: PassPreview = { groups: 3, records: 40, runs: 1, cost: 0.45, inScopeGroups: 10, inScopeRecords: 900, heldGroups: 2, seenGroups: 5, seenRecords: 860, remembers: true, fresh: false, top: [] };
    assert.equal(passLeftOut(preview), 'Left out: 860 records the reviewer has already seen as they are (5 whole groups); 2 groups in reviews already under way or waiting for you.');
    assert.equal(passLeftOut({ ...preview, heldGroups: 0, seenGroups: 0, seenRecords: 0 }), null);
  });
});
