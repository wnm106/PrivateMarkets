import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { drillStory, lineWords, limitText, measure, measureGap, reconciles, resultPart, signed, type DrillExplanation, type DrillLine } from './result-drill';

const oc: DrillExplanation = {
  result_id: 'r1',
  rule: { id: 'rule', code: 'OC', name: 'Class A/B Overcollateralization Test' },
  version: { id: 'v', number: 1, unit: 'PERCENTAGE', direction: 'MIN' },
  anchor: { entity_id: 'f', entity_name: 'Sample CLO' },
  anchor_entity_id: 'f',
  as_of_date: '2026-09-30',
  status: 'PASS',
  numerator: 372549600,
  denominator: 250000000,
  computed: 149.01984,
  unit_multiplier: 100,
  shape: 'LINES',
  layout: 'REPORT',
  lines: [
    { side: 'NUMERATOR', order: 1, label: 'Performing par', kind: 'SUM', sign: 1, counted: true, value: 368000000, contribution: 368000000, has_records: true, attribute_name: 'Funded Par Amount' },
    { side: 'NUMERATOR', order: 3, label: 'Excess CCC haircut', kind: 'EXCESS_OVER_PCT', sign: -1, counted: true, value: 710400, contribution: -710400, has_records: true, attribute_name: 'Funded Par Amount', excess: { pct: 7.5, pct_from: 'ATTRIBUTE', bucket: 30000000, total: 368000000, allowed: 27600000, excess_before_price: 2400000, avg_price: 70.4, price_factor: 0.296, price_attribute: 'FAIR_MARKET_PRICE', excess: 710400 } },
    { side: 'DENOMINATOR', order: 1, label: 'Par of notes ranked 2 or better', kind: 'SUM', sign: 1, counted: true, value: 250000000, contribution: 250000000, has_records: true },
  ],
  limit: { from: 'LINE', direction: 'MIN', hard: 118, attribute_name: 'OC Trigger' },
  cushion: { value: 31.01984, numerator: 77549600, numerator_at_limit: 295000000 },
};

describe('result drill', () => {
  it('formats the result, limit and headroom in the rule unit', () => {
    assert.equal(measure(oc, oc.computed), '149.02%');
    assert.equal(limitText(oc), 'At least 118%');
    assert.equal(measureGap(oc, oc.cushion!.value), '31.02 pts');
    assert.equal(signed(710400, -1), '− 710,400');
  });

  it('says whether the records add up to the scored amount', () => {
    const line = oc.lines[0];
    assert.equal(reconciles(line, { total: 60, contributionTotal: 368000000, rows: [] }), true);
    assert.equal(reconciles(line, { total: 60, contributionTotal: 363000000, rows: [] }), false);
    // An excess over a cap is no one record's, so it is not reconciled.
    assert.equal(reconciles(oc.lines[1], { total: 5, contributionTotal: null, rows: [] }), null);
    const wavg: DrillLine = { side: 'NUMERATOR', label: 'WARF', kind: 'WAVG', sign: 1, counted: true, value: 2836.78, contribution: 2836.78, has_records: true };
    assert.equal(reconciles(wavg, { total: 3, contributionTotal: 2836.78, rows: [] }), true);
  });

  it('explains an excess over a cap at market value', () => {
    assert.ok(lineWords(oc, oc.lines[1]).includes('reduced to market value'));
    assert.ok(lineWords(oc, oc.lines[1]).includes('taken away'));
  });

  it('publishes the figures the drill draws', () => {
    const story = drillStory(oc, { 'NUMERATOR:1': { total: 1, contributionTotal: 368000000, rows: [{ entityId: 'p', entityCode: 'P1', entityName: 'Loan A', value: 368000000, contribution: 368000000, sharePercent: 100 }] } });
    assert.equal(story.value, '149.02%');
    assert.equal(story.numeratorCushion, 77549600);
    const [performing, haircut, notes] = story.amounts;
    assert.deepEqual([performing.line, performing.records, performing.recordsAddUp], ['Performing par', 1, true]);
    assert.deepEqual([haircut.excess?.capPct, haircut.excess?.haircut], [7.5, 710400]);
    assert.equal(notes.records, undefined);
  });

  it('gives each numerator record its part of the result, so the parts add up to the result', () => {
    const share = { version: { id: 'v', number: 1, unit: 'PERCENTAGE' }, numerator: 45905000, computed: 10.66 } as const;
    const line = { side: 'NUMERATOR' as const, counted: true };
    const parts = [13510000, 12415000, 11520000, 8460000].map((amount) => resultPart(share, line, amount) as number);
    assert.ok(Math.abs(parts.reduce((sum, part) => sum + part, 0) - 10.66) < 1e-9);
    assert.ok(Math.abs(parts[0] - 3.1373) < 1e-3);
    assert.equal(resultPart(share, { side: 'DENOMINATOR' as const, counted: true }, 100), null);
    assert.equal(resultPart({ ...share, logic: 'asset_coverage' }, line, 100), null);
  });
});
