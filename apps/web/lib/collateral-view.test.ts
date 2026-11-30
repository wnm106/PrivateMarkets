import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  byBalance, formatMeasure, headline, latestRun, orderTests, poolFigures, primaryBalance, strata, strataFields, testLine,
  type BbResult, type BbRule, type CollateralAttr, type CollateralRecord,
} from './collateral-view';

function close(actual: number | null | undefined, expected: number, digits: number) {
  assert.ok(actual != null && Math.abs(actual - expected) < 10 ** -digits / 2, `${actual} is not close to ${expected}`);
}

const attrs: CollateralAttr[] = [
  { code: 'TERM', name: 'Remaining Term', dataType: 'INTEGER', group: 3, aggregation: 'WEIGHTED_AVG', weight: 'BAL', listValues: [] },
  { code: 'BAL', name: 'Balance', dataType: 'CURRENCY', group: 2, aggregation: 'SUM', listValues: [] },
  { code: 'TYPE', name: 'Type', dataType: 'STRING', group: 1, aggregation: 'NONE', listValues: ['A', 'B'] },
  { code: 'NOTE', name: 'Note', dataType: 'STRING', group: 4, aggregation: 'NONE', listValues: [] },
];
const records: CollateralRecord[] = [
  { id: '1', code: 'R1', name: 'One', values: { BAL: '100', TERM: '10', TYPE: 'A' } },
  { id: '2', code: 'R2', name: 'Two', values: { BAL: '300', TERM: '30', TYPE: 'B' } },
  { id: '3', code: 'R3', name: 'Three', values: { BAL: '100', TYPE: 'A' } },
];

describe('collateral pool', () => {
  it('measures the pool by its first summed money field', () => {
    assert.equal(primaryBalance(attrs)?.code, 'BAL');
  });

  it('adds up and weights each field the way the field says', () => {
    const figures = poolFigures(attrs, records);
    assert.equal(figures.find((f) => f.attr.code === 'BAL')?.value, 500);
    // (100*10 + 300*30) / 400; the record with no term is not weighted in.
    assert.equal(figures.find((f) => f.attr.code === 'TERM')?.value, 25);
    assert.equal(figures.find((f) => f.attr.code === 'TERM')?.counted, 2);
  });

  it('breaks the pool down by fields with a list of values, largest first', () => {
    assert.deepEqual(strataFields(attrs).map((a) => a.code), ['TYPE']);
    const rows = strata(attrs[2], attrs[1], records);
    assert.deepEqual(rows.map((r) => [r.value, r.balance, r.share, r.count]), [['B', 300, 60, 1], ['A', 200, 40, 2]]);
  });

  it('lists records largest balance first', () => {
    assert.deepEqual(byBalance(records, attrs[1]).map((r) => r.id), ['2', '1', '3']);
  });
});

const rule = (over: Partial<BbRule>): BbRule => ({
  id: 'r', code: 'X', name: 'Rule', category: 'CONCENTRATION', metadata: {}, unit: 'PERCENTAGE', direction: 'MAX', versionMetadata: {}, ...over,
});
const result = (over: Partial<BbResult>): BbResult => ({
  id: 'x', runId: 'run', ruleId: 'r', group: null, numerator: null, denominator: null, computed: null, soft: null, hard: null,
  status: 'PASS', contributingCount: 0, asOfDate: '2026-11-25', evaluatedAt: '2026-11-25T10:00:00Z', detail: null, ...over,
});

describe('borrowing base', () => {
  it('reads the advance test as a borrowing base', () => {
    const view = headline(result({
      numerator: 118.5, denominator: 144.6, computed: 81.9, hard: 85, soft: 80.75, status: 'SOFT_BREACH',
      detail: { terms: [
        { side: 'numerator', label: 'Loans outstanding', value: 118.5, sign: 1 },
        { side: 'denominator', label: 'Pool', value: 185.3, sign: 0 },
        { side: 'denominator', label: 'Eligible', value: 152, sign: 1 },
        { side: 'denominator', label: 'Excess', value: 7.4, sign: -1 },
      ] },
    }));
    close(view.borrowingBase, 122.91, 2);
    close(view.availability, 4.41, 2);
    assert.equal(view.pool, 185.3);
    close(view.notEligible, 33.3, 5);
    assert.deepEqual(view.terms.map((t) => t.contribution), [0, 152, -7.4]);
  });

  it('keeps only each rule\'s newest run for the as-of date', () => {
    const rows = [
      result({ id: 'a', runId: 'old', evaluatedAt: '2026-11-25T09:00:00Z' }),
      result({ id: 'b', runId: 'new', evaluatedAt: '2026-11-25T11:00:00Z' }),
      result({ id: 'c', runId: 'new', evaluatedAt: '2026-11-25T11:00:00Z', group: 'G' }),
      result({ id: 'd', runId: 'other-day', asOfDate: '2026-10-31', evaluatedAt: '2026-11-25T12:00:00Z' }),
    ];
    assert.deepEqual(latestRun(rows, '2026-11-25').get('r')?.map((r) => r.id), ['b', 'c']);
  });

  it('leads a grouped test with the group closest to its limit', () => {
    const line = testLine(rule({}), [
      result({ id: 'a', group: 'Small', computed: 5, hard: 15 }),
      result({ id: 'b', group: 'Big', computed: 15.6, hard: 15, status: 'HARD_BREACH' }),
    ]);
    assert.equal(line.lead?.group, 'Big');
    assert.equal(line.status, 'HARD_BREACH');
    close(line.headroom, -0.6, 5);
  });

  it('measures headroom above a minimum', () => {
    const line = testLine(rule({ direction: 'MIN', unit: 'RATIO', metadata: { value_format: 'MONTHS' } }), [result({ computed: 38.2, hard: 24 })]);
    close(line.headroom, 14.2, 5);
    assert.equal(formatMeasure(line.rule, 38.22), '38.2 mo');
  });

  it('puts breaches first, then watches', () => {
    const lines = [
      testLine(rule({ name: 'A' }), [result({ status: 'PASS' })]),
      testLine(rule({ name: 'B' }), [result({ status: 'SOFT_BREACH' })]),
      testLine(rule({ name: 'C' }), [result({ status: 'HARD_BREACH' })]),
    ];
    assert.deepEqual(orderTests(lines).map((l) => l.rule.name), ['C', 'B', 'A']);
  });
});
