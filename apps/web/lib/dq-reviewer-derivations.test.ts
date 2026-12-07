import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Derivation } from '@/components/detail/DerivedValue';
import { DERIVATION_ROWS } from './dq-derivations';
import { reviewScope, type ReviewerItem, type ReviewerRun } from './dq-reviewer';
import { reviewerFigures } from './dq-reviewer-derivations';

const refs = (ids: string[]) => Promise.resolve(new Map(
  ids.filter((id) => id !== 'hidden').map((id) => [id, { id, entityName: `Record ${id}`, entityCode: id.toUpperCase(), domainCode: 'FUND' }]),
));

const item = (index: number, kind: 'FIX' | 'RULE', extra: Partial<ReviewerItem> = {}): ReviewerItem => ({
  summary: `Change ${index}`, tool: 'set_values', kind, confidence: 'HIGH', needsReview: false, target: `Target ${index}`,
  entityId: kind === 'FIX' ? `e${index}` : null, attributeCode: kind === 'FIX' ? 'NAV' : null, value: kind === 'FIX' ? String(index) : null, ...extra,
});

const run: ReviewerRun = {
  id: 'r', status: 'WAITING', createdAt: '2026-11-29T10:00:00Z', finishedAt: null, focus: null, recordCount: 30, summary: null,
  remediations: 45, ruleSuggestions: 1, confident: 1, waitingForReview: true, approvedByGrant: false, errorMessage: null,
  entityIds: ['hidden', ...Array.from({ length: 29 }, (_, index) => `e${index}`)],
  items: [item(1, 'FIX'), item(2, 'FIX', { needsReview: true }), item(3, 'RULE')],
};

const figures = reviewerFigures(refs);

/** Every row with a value answers right-click: bound to its attribute or explained in turn. */
function assertAnswers(how: Derivation, rows = how.rows ?? []) {
  for (const row of rows) assert.ok(!row.value || row.bind || row.how, `${how.title}: ${row.label} answers right-click`);
}

test('a proposed fix is bound to its attribute, and the changes past the ones kept are counted', async () => {
  const how = figures.fixes(run)();
  const loaded = await how.load!();
  assert.equal(loaded.rows.length, 2);
  assert.equal(loaded.more, 43);
  assert.equal(loaded.rows[0].value, '1');
  assert.deepEqual(loaded.rows[0].bind, { entityId: 'e1', entityName: 'Record e1', domainCode: 'FUND', code: 'NAV', name: 'NAV', asOfDate: undefined });
  assertAnswers(how, loaded.rows);
});

test('confident fixes leave out a flagged one, and a rule change explains itself', async () => {
  assert.deepEqual((await figures.confidentFixes(run)().load!()).rows.map((row) => row.label), ['Record e1']);
  const how = figures.ruleChanges(run)();
  const loaded = await how.load!();
  assert.equal(loaded.rows[0].label, 'Target 3');
  assertAnswers(how, loaded.rows);
});

test('the records reviewed are named, and one the user cannot open says so', async () => {
  const how = figures.recordsReviewed(run)();
  const loaded = await how.load!();
  assert.equal(loaded.rows.length, DERIVATION_ROWS);
  assert.equal(loaded.more, 30 - DERIVATION_ROWS);
  assert.equal(loaded.rows[0].label, 'A record you cannot open');
  assert.equal(loaded.rows[1].label, 'Record e0');
  assertAnswers(how, loaded.rows);
});

test('the next run lists its records with the failing value bound', () => {
  const scope = reviewScope({ rules: [{ ruleCode: 'R', ruleName: 'NAV is positive', severity: 'HIGH', failingEntities: [
    { id: 'a', entityName: 'Fund A', domainCode: 'FUND', attributeCode: 'NAV', attributeName: 'Net asset value', actualValue: '-1' },
    { id: 'b', entityName: 'Fund B', domainCode: 'FUND', actualValue: 'nav=2' },
  ] }] });
  const how = figures.scopeRecords(scope, {})();
  assert.equal(how.rows?.[0].bind?.code, 'NAV');
  assert.equal(how.rows?.[0].sub, 'Net asset value');
  assertAnswers(how);
});

test('each count in the waiting reviews opens in turn', () => {
  const how = figures.waitingReviews([run])();
  assertAnswers(how);
  assertAnswers(how.rows![0].how!());
});

test('a rule suggestion is named for a reader, and its code never appears', () => {
  const suggestion = {
    id: 's', clientName: 'Harbor Lite', kind: 'CHANGE_RULE' as const, ruleCode: 'POSITION_COST_NONNEGATIVE', ruleName: 'Cost Basis Not Negative',
    domainCode: 'POSITION', attributeCode: 'COST_BASIS', ruleType: 'COMPARISON', severity: 'HIGH', ruleExpression: 'cost_basis >= 0', ruleDescription: null,
    rationale: 'Three records have negative cost', evidence: ['POSITION-3 cost basis is -2'], sampled: 100, wouldFail: 3, status: 'OPEN', sourceRunId: 'r',
    decidedByName: null, decidedAt: null, decisionNote: null, updatedAt: '2026-12-01T10:00:00Z', canDecide: true,
    current: { ruleName: 'Cost Basis Not Negative', severity: 'LOW', ruleExpression: 'cost_basis > 0', active: true },
  };
  const how = figures.openSuggestions([suggestion])();
  assert.equal(how.rows?.[0].label, 'Change: Cost Basis Not Negative');
  assert.equal(how.rows?.[0].value, 'HIGH');
  assert.match(how.rows![0].how!().formula || '', /Cost Basis Not Negative/);
  assert.doesNotMatch(JSON.stringify(how), /POSITION_COST_NONNEGATIVE/);
  assert.match(figures.asSaved(suggestion, 'LOW')().formula || '', /Cost Basis Not Negative/);
});

