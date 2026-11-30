import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { finishedDecision, fixesFor, groupDecisions, forRule, indexSuggestions, markLabel, reviewProgress, splitFixes, suggestionsSummary, withChoice, type Suggestion } from './dq-suggestions';

function suggestion(over: Partial<Suggestion>): Suggestion {
  return {
    reviewId: 'rev', runId: 'run', itemId: 'c1', tool: 'submit_manual_override', kind: 'FIX', confidence: 'MEDIUM', needsReview: false,
    summary: 'Set Currency to USD', rationale: 'SOFR is a dollar rate', evidence: [], entityId: 'p1', entityName: 'Position 1', domainCode: 'POSITION',
    attributeCode: 'POSITION_CURRENCY', value: 'USD', ruleCode: null, ruleName: null, ruleKind: null, ruleExpression: null, sampled: null, wouldFail: null, choice: null,
    ...over,
  };
}

const fixA = suggestion({ itemId: 'c1', entityId: 'p1' });
const fixB = suggestion({ itemId: 'c2', entityId: 'p2', needsReview: true });
const fixCost = suggestion({ itemId: 'c3', entityId: 'p1', attributeCode: 'COST_BASIS', value: '0' });
const rule = suggestion({ itemId: 'c4', kind: 'RULE', tool: 'suggest_dq_rule_change', entityId: null, attributeCode: 'COST_BASIS', value: null, ruleCode: 'POS_COST_NOT_NEGATIVE', ruleName: 'Cost Basis Not Negative', ruleKind: 'CHANGE_RULE', sampled: 852, wouldFail: 1 });

describe('reviewer suggestions on the data quality screen', () => {
  const index = indexSuggestions([fixA, fixB, fixCost, rule]);

  it('finds a fix by record and attribute, whatever the case of the code', () => {
    assert.deepEqual(fixesFor(index, 'p1', 'position_currency'), [fixA]);
    assert.deepEqual(fixesFor(index, 'p1', null), []);
    assert.equal(index.byEntity.get('p1')?.length, 2);
    assert.equal(index.byAttribute.get('POSITION_CURRENCY')?.length, 2);
  });

  it('puts on a rule row the fixes for the records it fails and changes to the rule itself', () => {
    const row = { ruleCode: 'pos_cost_not_negative', attributeCode: 'COST_BASIS', failingEntities: [{ id: 'p1' }, { id: 'p9' }] };
    assert.deepEqual(forRule(index, row), [fixCost, rule]);
    const split = splitFixes(index, [row]);
    assert.deepEqual(split.quality, [fixCost]);
    assert.deepEqual(split.other, [fixA, fixB]);
  });

  it('says how many wait and how many it flagged', () => {
    assert.equal(markLabel([fixA, fixB]), '2 suggested · 1 needs you');
    assert.equal(markLabel(withChoice([fixA, fixB], fixB, 'APPROVE')), '1 suggested');
    assert.equal(markLabel([{ ...fixA, choice: 'REJECT' }]), '1 decided');
  });

  it('finishes a review only once every change has a choice', () => {
    const items = [fixA, fixB];
    assert.equal(finishedDecision(items, 'rev'), null);
    const chosen = withChoice(withChoice(items, fixA, 'APPROVE'), fixB, 'REJECT');
    assert.deepEqual(reviewProgress(chosen, 'rev'), { total: 2, approved: 1, rejected: 1, open: 0 });
    assert.deepEqual(finishedDecision(chosen, 'rev'), { items: { c1: { decision: 'APPROVE' }, c2: { decision: 'REJECT' } } });
    assert.equal(finishedDecision(chosen, 'other'), null);
  });

  it('tells the assistant what waits, and nothing when there is none', () => {
    assert.equal(suggestionsSummary([]), null);
    const summary = suggestionsSummary([fixA, rule]) as Record<string, any>;
    assert.equal(summary.open, 2);
    assert.equal(summary.fixes[0].value, 'USD');
    assert.equal(summary.ruleChanges[0].wouldFail, 1);
  });

  it('gathers the changes one decision made, and leaves single changes alone', () => {
    const g = { groupKey: 'MISSING:POSITION_CURRENCY:POSITION|POSITION_CURRENCY|USD', groupLabel: 'SOFR loans are USD', groupSize: 2 };
    const groups = groupDecisions([{ ...fixA, ...g }, { ...fixB, ...g }, fixCost, { ...rule, groupKey: 'solo' }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].label, 'SOFR loans are USD');
    assert.deepEqual(groups[0].items.map((item) => item.itemId), ['c1', 'c2']);
  });
});
