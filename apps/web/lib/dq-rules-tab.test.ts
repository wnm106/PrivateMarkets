import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dqRuleCounts, dqRulesTab, filterDqRules, inForce, NO_DQ_RULE_FILTERS, ownerLabel, type DqRuleRow } from './dq-rules-tab';

const rule = (code: string, extra: Partial<DqRuleRow> = {}): DqRuleRow => ({
  id: code, ruleCode: code, ruleName: code, domainCode: 'FUND', attributeCode: null, ruleType: 'VALIDITY', severity: 'HIGH',
  ruleExpression: 'nav < 0', ruleDescription: null, isActive: true, updatedAt: '2026-12-06', scope: 'SHARED',
  offForClient: false, offReason: null, canChange: false, ...extra,
});

const rules = [
  rule('SHARED_ON'),
  rule('SHARED_OFF', { offForClient: true, offReason: 'Not for us', ownCopyCode: 'SHARED_OFF_OWN' }),
  rule('SHARED_OFF_OWN', { scope: 'CLIENT', forkedFromCode: 'SHARED_OFF', sharedChangedSinceFork: true }),
  rule('OWN_INACTIVE', { scope: 'CLIENT', isActive: false }),
];

test('counts what checks the client now, its own rules, switch-offs and copies behind their shared rule', () => {
  const counts = dqRuleCounts(rules);
  assert.deepEqual(counts.inForce.map((r) => r.ruleCode), ['SHARED_ON', 'SHARED_OFF_OWN']);
  assert.equal(counts.own.length, 2);
  assert.deepEqual(counts.offHere.map((r) => r.ruleCode), ['SHARED_OFF']);
  assert.deepEqual(counts.copies.map((r) => r.ruleCode), ['SHARED_OFF_OWN']);
  assert.deepEqual(counts.changedSinceCopy.map((r) => r.ruleCode), ['SHARED_OFF_OWN']);
  assert.equal(inForce(rules[1]), false);
  assert.equal(ownerLabel(rules[2]), 'This client, copy of SHARED_OFF');
});

test('filters by owner as the Owner list does', () => {
  const pick = (owner: string) => filterDqRules(rules, { ...NO_DQ_RULE_FILTERS, owner }).map((r) => r.ruleCode);
  assert.deepEqual(pick('own'), ['SHARED_OFF_OWN', 'OWN_INACTIVE']);
  assert.deepEqual(pick('off'), ['SHARED_OFF']);
  assert.deepEqual(pick('changed'), ['SHARED_OFF_OWN']);
});

test('publishes null until the rules load, then the story with the filters in force', () => {
  assert.equal(dqRulesTab(null).data, null);
  const data = dqRulesTab(rules, { ...NO_DQ_RULE_FILTERS, owner: 'own' }).data as any;
  assert.equal(data.rules, 4);
  assert.equal(data.inForce, 2);
  assert.deepEqual(data.filters, { owner: 'own' });
  assert.equal(data.shown, 2);
  assert.deepEqual(data.sharedSwitchedOffHere, [{ code: 'SHARED_OFF', reason: 'Not for us', ownCopy: 'SHARED_OFF_OWN' }]);
  assert.deepEqual(data.copiesWhoseSharedRuleChanged, [{ code: 'SHARED_OFF_OWN', copiedFrom: 'SHARED_OFF' }]);
  assert.equal(data.list[0].sharedChangedSinceCopy, true);
  assert.equal(dqRulesTab(rules).data!.filters, undefined);
});
