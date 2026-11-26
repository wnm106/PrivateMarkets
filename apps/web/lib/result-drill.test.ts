import { describe, expect, it } from 'vitest';
import { drillStory, lineWords, limitText, measure, measureGap, reconciles, signed, type DrillExplanation, type DrillLine } from './result-drill';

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
    expect(measure(oc, oc.computed)).toBe('149.02%');
    expect(limitText(oc)).toBe('At least 118%');
    expect(measureGap(oc, oc.cushion!.value)).toBe('31.02 pts');
    expect(signed(710400, -1)).toBe('− 710,400');
  });

  it('says whether the records add up to the scored amount', () => {
    const line = oc.lines[0];
    expect(reconciles(line, { total: 60, contributionTotal: 368000000, rows: [] })).toBe(true);
    expect(reconciles(line, { total: 60, contributionTotal: 363000000, rows: [] })).toBe(false);
    // An excess over a cap is no one record's, so it is not reconciled.
    expect(reconciles(oc.lines[1], { total: 5, contributionTotal: null, rows: [] })).toBeNull();
    const wavg: DrillLine = { side: 'NUMERATOR', label: 'WARF', kind: 'WAVG', sign: 1, counted: true, value: 2836.78, contribution: 2836.78, has_records: true };
    expect(reconciles(wavg, { total: 3, contributionTotal: 2836.78, rows: [] })).toBe(true);
  });

  it('explains an excess over a cap at market value', () => {
    expect(lineWords(oc, oc.lines[1])).toContain('reduced to market value');
    expect(lineWords(oc, oc.lines[1])).toContain('taken away');
  });

  it('publishes the figures the drill draws', () => {
    const story = drillStory(oc, { 'NUMERATOR:1': { total: 1, contributionTotal: 368000000, rows: [{ entityId: 'p', entityCode: 'P1', entityName: 'Loan A', value: 368000000, contribution: 368000000, sharePercent: 100 }] } });
    expect(story.value).toBe('149.02%');
    expect(story.numeratorCushion).toBe(77549600);
    expect(story.amounts[0]).toMatchObject({ line: 'Performing par', records: 1, recordsAddUp: true });
    expect(story.amounts[1].excess).toMatchObject({ capPct: 7.5, haircut: 710400 });
    expect(story.amounts[2].records).toBeUndefined();
  });
});
