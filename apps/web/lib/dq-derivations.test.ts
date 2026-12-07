import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Derivation } from '@/components/detail/DerivedValue';
import { DERIVATION_ROWS, dqFigures } from './dq-derivations';
import type { AvailabilityDetailData, Dashboard, StaleReport } from './dq-model';

const record = (index: number) => ({ id: `id-${index}`, entityCode: `E${index}`, entityName: `Record ${index}`, domainCode: 'FUND' });

const failing = Array.from({ length: 30 }, (_, index) => ({ ...record(index), attributeCode: 'NAV', attributeName: 'NAV', message: null, actualValue: String(index) }));

const dashboard = {
  summary: { requiredSlots: 10, populatedSlots: 8, missingSlots: 2, availabilityPercent: 80, passingChecks: 70, failingChecks: 30, qualityPercent: 70 },
  availability: [{ attributeCode: 'NAV', attributeName: 'NAV', domainCode: 'FUND', requiredCount: 10, missingCount: 2, availabilityPercent: 80, resolvedCount: 0, introducedCount: 0 }],
  quality: [{ ruleId: 'r1', ruleName: 'NAV is positive', severity: 'HIGH', attributeCode: 'NAV', attributeName: 'NAV', entityCount: 100, failingCount: 30, passingCount: 70, acceptedCount: 0, failingEntities: failing, acceptedEntities: [], resolvedEntities: [], introducedEntities: [], resolvedCount: 0, introducedCount: 0 }],
  trajectory: [],
  overrideMatches: [],
  consensusConflicts: [],
  scores: null,
} as unknown as Dashboard;

const stale: StaleReport = { olderThanDays: 30, asOfDate: '2026-11-26', count: 500, attributes: [] };

const detail: AvailabilityDetailData = { missingEntities: [record(1), record(2)], resolvedEntities: [], introducedEntities: [] };

const figures = dqFigures({ dashboard, stale, fromDate: '2026-11-25', toDate: '2026-11-26', readAvailability: async () => detail });

/** Every row of a panel is bound to an attribute or explains itself. */
function assertBound(how: Derivation) {
  for (const row of how.rows ?? []) assert.ok(row.bind || row.how, `${how.title}: ${row.label} answers right-click`);
}

test('each figure in a panel answers right-click in turn', () => {
  const rule = dashboard.quality[0];
  const attribute = dashboard.availability[0];
  for (const how of [
    figures.availabilityPercent(), figures.populated(), figures.required(), figures.missing(), figures.qualityPercent(),
    figures.ruleChecked(rule)(), figures.ruleFailing(rule)(), figures.attributePercent(attribute)(), figures.score(null, 'Score')(),
  ]) assertBound(how);
});

test('a failing record is bound to its attribute on the end date, and the rest are counted', () => {
  const how = figures.ruleFailing(dashboard.quality[0])();
  assert.equal(how.rows?.length, DERIVATION_ROWS);
  assert.equal(how.more, 30 - DERIVATION_ROWS);
  assert.deepEqual(how.rows?.[0].bind, { entityId: 'id-0', entityName: 'Record 0', domainCode: 'FUND', code: 'NAV', name: 'NAV', asOfDate: '2026-11-26' });
});

test('a renamed entity type reads the client name in a panel', () => {
  const named = dqFigures({
    dashboard, stale, fromDate: '2026-11-25', toDate: '2026-11-26', readAvailability: async () => detail,
    typeNames: { FUND: 'Portfolio' },
  });
  assert.equal(named.missing().rows?.[0].sub, 'Portfolio');
});

test('a panel writes a value as its attribute does, and a blank as the formatter says', () => {
  const written = dqFigures({ dashboard, stale, fromDate: '2026-11-25', toDate: '2026-11-26', readAvailability: async () => detail, valueText: (code, value) => `${code}=${value}` });
  assert.equal(written.ruleFailing(dashboard.quality[0])().rows?.[0].value, 'NAV=0');
});

test('missing records are read when their panel opens', async () => {
  const how = figures.attributeMissing(dashboard.availability[0])();
  const loaded = await how.load!();
  assert.deepEqual(loaded.rows.map((row) => row.bind?.entityId), ['id-1', 'id-2']);
  assert.equal(loaded.more, 0);
});

test('a stale count past what was read says so', () => {
  const how = figures.staleCount();
  assert.equal(how.value, (500).toLocaleString());
  assert.equal(how.more, 500);
  assert.match(how.formula, /oldest of 500/);
});
