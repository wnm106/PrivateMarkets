import { describe, expect, it } from 'vitest';
import { groupKey, missingGroupsOf, passBatches, passCost, passDelta, seenIndex, valueHash, planAttributeCodes, planGroups, roughCost, usageByAttribute } from './dq-review-plan';

const dashboard = {
  quality: [
    {
      ruleCode: 'POSITION_COST_NONNEGATIVE', ruleName: 'Cost Basis Not Negative', severity: 'HIGH', domainCode: 'POSITION', attributeCode: 'COST_BASIS', entityCount: 852, failingCount: 3,
      failingEntities: [
        { id: 'p1', domainCode: 'POSITION', actualValue: '-9000' },
        { id: 'p2', domainCode: 'POSITION', actualValue: '-9000' },
        { id: 'p3', domainCode: 'POSITION', actualValue: '-29000' },
      ],
    },
    { ruleCode: 'ISSUER_SECTOR_GICS', ruleName: 'Sector Is GICS', severity: 'MEDIUM', domainCode: 'ISSUER', attributeCode: 'SECTOR', entityCount: 353, failingCount: 1, failingEntities: [{ id: 'i1', domainCode: 'ISSUER', actualValue: '' }] },
    { ruleCode: 'PASSING', ruleName: 'Passes', severity: 'LOW', attributeCode: 'NAV', failingCount: 0, failingEntities: [] },
  ],
  availability: [
    { attributeCode: 'POSITION_CURRENCY', attributeName: 'Position Currency', domainCode: 'POSITION', requiredCount: 852, missingCount: 759 },
    { attributeCode: 'FULL', attributeName: 'Full', domainCode: 'POSITION', requiredCount: 852, missingCount: 0 },
  ],
};
const usage = [
  { attributeCode: 'SECTOR', usedBy: 3, compliance: [{ ruleName: 'Sector limit' }], calculations: [], narratives: [], identifiers: [] },
  { attributeCode: 'COST_BASIS', usedBy: 0 },
];

describe('the review plan', () => {
  it('groups each failing rule and each missing attribute by type, and ranks them by what they are worth', () => {
    const groups = planGroups(dashboard, usage);
    expect(groups.map((group) => group.key)).toEqual([
      groupKey('MISSING', 'POSITION_CURRENCY', 'POSITION'),
      groupKey('RULE', 'POSITION_COST_NONNEGATIVE', 'POSITION'),
      groupKey('RULE', 'ISSUER_SECTOR_GICS', 'ISSUER'),
    ]);
    const cost = groups[1];
    expect(cost).toMatchObject({ kind: 'RULE', records: 3, checked: 852, severity: 'HIGH', values: [{ value: '-9000', count: 2 }, { value: '-29000', count: 1 }], impact: 9 });
    // One issuer, but a compliance rule reads its sector: 1 record x MEDIUM 2 x (1 + 3 readers).
    expect(groups[2]).toMatchObject({ records: 1, usedBy: 3, readBy: ['compliance rule Sector limit'], impact: 8, values: [{ value: '(blank)', count: 1 }] });
    expect(groups[2].why).toBe('1 record fail, MEDIUM; read by compliance rule Sector limit');
  });

  it('narrows to records or rules; a filter by rule leaves missing values out', () => {
    const forRecord = planGroups(dashboard, usage, { entityIds: ['p3'] });
    expect(forRecord.map((group) => [group.key, group.records])).toEqual([[groupKey('RULE', 'POSITION_COST_NONNEGATIVE', 'POSITION'), 1]]);
    expect(planGroups(dashboard, usage, { ruleCodes: ['issuer_sector_gics'] }).map((group) => group.ruleCode)).toEqual(['ISSUER_SECTOR_GICS']);
    expect(planGroups(dashboard, usage, { ruleCodes: ['issuer_sector_gics'], missingWithin: 'as-read' }).some((group) => group.kind === 'MISSING')).toBe(false);
  });

  it('keeps the missing values of chosen records: as read for one record, or as counted among several', () => {
    const missing = groupKey('MISSING', 'POSITION_CURRENCY', 'POSITION');
    // One record's page reads the dashboard for that record, so its availability is its own.
    expect(planGroups(dashboard, usage, { entityIds: ['p3'], missingWithin: 'as-read' }).find((group) => group.key === missing)?.records).toBe(759);
    // New failures on several records: only those of them missing the value, never more than the type.
    const among = planGroups(dashboard, usage, { entityIds: ['p1', 'p2', 'p3'], missingWithin: new Map([[missing, 2]]) });
    expect(among.find((group) => group.key === missing)).toMatchObject({ kind: 'MISSING', records: 2 });
    expect(planGroups(dashboard, usage, { entityIds: ['p1'], missingWithin: new Map() }).some((group) => group.kind === 'MISSING')).toBe(false);
    expect(missingGroupsOf(dashboard)).toEqual([{ key: missing, attributeCode: 'POSITION_CURRENCY', domainCode: 'POSITION' }]);
  });

  it('splits a full pass into runs of at most 12 groups, most valuable first, and sums the cost run by run', () => {
    const keys = Array.from({ length: 76 }, (_, index) => `G${index}`);
    const batches = passBatches(keys);
    expect(batches.map((batch) => batch.length)).toEqual([12, 12, 12, 12, 12, 12, 4]);
    expect(batches[0][0]).toBe('G0');
    expect(batches.flat()).toEqual(keys);
    expect(passCost(76)).toEqual({ runs: 7, cost: 8.65 });
    expect(passCost(0)).toEqual({ runs: 0, cost: 0 });
  });

  it('reads usage for the attributes that fail or are missing, and gives a rough cost', () => {
    expect(planAttributeCodes(dashboard)).toEqual(['COST_BASIS', 'SECTOR', 'POSITION_CURRENCY']);
    expect(usageByAttribute([{ attributeCode: 'x', usedBy: 0, narratives: [{ name: 'LP review' }] }]).get('X')).toEqual({ usedBy: 1, readBy: ['report LP review'] });
    expect(roughCost(0)).toBe(0);
    expect(roughCost(5)).toBe(0.65);
  });

  it('sends a later pass only the records the reviewer has not seen with their current value', () => {
    const groups = [
      { key: 'RULE:COST:POSITION', members: [{ id: 'p1', value: '-9000' }, { id: 'p2', value: '-9000' }, { id: 'p3', value: '-5' }] },
      { key: 'MISSING:CCY:POSITION', members: [{ id: 'p1', value: null }, { id: 'p4', value: null }] },
      { key: 'RULE:NEW:DEAL', members: [{ id: 'd1', value: 'x' }] },
    ];
    const seen = seenIndex([
      { groupKey: 'rule:cost:position', entityId: 'p1', valueHash: valueHash('-9000') },
      // Seen with another value: it changed, so it goes again.
      { groupKey: 'RULE:COST:POSITION', entityId: 'p3', valueHash: valueHash('-29000') },
      { groupKey: 'MISSING:CCY:POSITION', entityId: 'p1', valueHash: valueHash(null) },
      { groupKey: 'MISSING:CCY:POSITION', entityId: 'p4', valueHash: valueHash('') },
    ]);
    const delta = passDelta(groups, seen);
    expect(delta.map((group) => [group.key, group.records.map((record) => record.id), group.members])).toEqual([
      ['RULE:COST:POSITION', ['p2', 'p3'], 3],
      ['RULE:NEW:DEAL', ['d1'], 1],
    ]);
    // Looking again at everything ignores what was seen.
    expect(passDelta(groups, seen, true).map((group) => group.records.length)).toEqual([3, 2, 1]);
    expect(passDelta(groups, new Map()).map((group) => group.records.length)).toEqual([3, 2, 1]);
  });

  it('fingerprints a value without keeping it', () => {
    expect(valueHash(null)).toBe('BLANK');
    expect(valueHash('')).toBe('BLANK');
    expect(valueHash('-9000')).toBe(valueHash('-9000'));
    expect(valueHash('-9000')).not.toBe(valueHash('-9001'));
    expect(valueHash('-9000')).not.toContain('9000');
  });
});
