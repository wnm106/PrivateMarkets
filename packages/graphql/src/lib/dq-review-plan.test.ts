import { describe, expect, it } from 'vitest';
import { groupKey, planAttributeCodes, planGroups, roughCost, usageByAttribute } from './dq-review-plan';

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

  it('narrows to records or rules, and leaves missing values to a plan of a type or the book', () => {
    const forRecord = planGroups(dashboard, usage, { entityIds: ['p3'] });
    expect(forRecord.map((group) => [group.key, group.records])).toEqual([[groupKey('RULE', 'POSITION_COST_NONNEGATIVE', 'POSITION'), 1]]);
    expect(planGroups(dashboard, usage, { ruleCodes: ['issuer_sector_gics'] }).map((group) => group.ruleCode)).toEqual(['ISSUER_SECTOR_GICS']);
  });

  it('reads usage for the attributes that fail or are missing, and gives a rough cost', () => {
    expect(planAttributeCodes(dashboard)).toEqual(['COST_BASIS', 'SECTOR', 'POSITION_CURRENCY']);
    expect(usageByAttribute([{ attributeCode: 'x', usedBy: 0, narratives: [{ name: 'LP review' }] }]).get('X')).toEqual({ usedBy: 1, readBy: ['report LP review'] });
    expect(roughCost(0)).toBe(0);
    expect(roughCost(5)).toBe(0.65);
  });
});
