import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateFigures, gateLine, gateTabData, sortGateRules, sourceLabel, wonLabel, type GateRule, type GateSummary } from './dq-gate';

const rule = (code: string, extra: Partial<GateRule> = {}): GateRule => ({
  ruleId: code, ruleCode: code, ruleName: code, ruleDescription: null, severity: 'HIGH', domainCode: 'FUND',
  attributeCode: 'NAV', attributeName: 'NAV', shared: false, held: 0, raised: 0, records: 0, opened: 0, cleared: 0,
  sources: [], wonInstead: [], ...extra,
});

const summary: GateSummary = {
  held: 12, records: 11, sources: 3, raised: 1, opened: 4, cleared: 2, gatingRules: 2,
  rules: [
    rule('QUIET'),
    rule('NAV_NOT_NEGATIVE', {
      held: 12, records: 11, opened: 4, cleared: 2,
      sources: [{ sourceCode: 'BLOOMBERG', sourceName: 'Bloomberg', priority: 1, held: 9 }, { sourceCode: 'WSO', sourceName: 'WSO', priority: 3, held: 3 }],
      wonInstead: [{ sourceCode: 'ADMIN', sourceName: 'Administrator', records: 10 }, { sourceCode: null, sourceName: 'None, left blank', records: 1 }],
    }),
  ],
};

test('the Quality card line counts values and sources', () => {
  assert.equal(gateLine(summary), '12 values held at the gate · 3 sources');
  assert.equal(gateLine({ ...summary, held: 1, sources: 1 }), '1 value held at the gate · 1 source');
});

test('held rules come first, then by name', () => {
  assert.deepEqual(sortGateRules(summary.rules).map((row) => row.ruleCode), ['NAV_NOT_NEGATIVE', 'QUIET']);
});

test('a source is named with its rank, and what won instead in a few words', () => {
  assert.equal(sourceLabel({ sourceName: 'Bloomberg', priority: 1 }), 'Bloomberg (rank 1)');
  assert.equal(sourceLabel({ sourceName: 'Bloomberg', priority: null }), 'Bloomberg');
  assert.equal(wonLabel(summary.rules[1]), 'Administrator +1');
  assert.equal(wonLabel(rule('BLANK', { wonInstead: [{ sourceCode: null, sourceName: 'x', records: 2 }] })), 'None, left blank');
  assert.equal(wonLabel(rule('NONE')), '—');
});

test('each figure explains itself with the rows it counts', () => {
  const how = gateFigures(summary, { fromDate: '2026-12-01', toDate: '2026-12-07', knownAt: null });
  assert.equal(how.held().value, '12');
  assert.deepEqual(how.held().rows?.map((row) => row.label), ['NAV_NOT_NEGATIVE']);
  assert.deepEqual(how.sources().rows?.map((row) => [row.label, row.value]), [['Bloomberg', '9 held'], ['WSO', '3 held']]);
  assert.equal(how.ruleWon(summary.rules[1])().rows?.[1].label, 'None, left blank');
});

test('the tab publishes the same figures, and nothing before it loads', () => {
  assert.equal(gateTabData(null), null);
  const data = gateTabData(summary)!;
  assert.equal(data.heldAtGate, 12);
  assert.equal(data.gatingRules[0].code, 'NAV_NOT_NEGATIVE');
  assert.deepEqual(data.gatingRules[0].wonInstead[1], { source: 'None, left blank', records: 1 });
});
