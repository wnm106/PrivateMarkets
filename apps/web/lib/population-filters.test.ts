import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allPopulationFiltersQuery, conditionsFromInput, conditionsToInput, filterSummary, filtersByDomain, populationFiltersStory, sameConditions, suggestPopulationCode, type PopulationFilter } from './population-filters';

const rows = [
  { appliesTo: 'BASE', conditionGroup: 1, conditionOrder: 1, attributeCode: 'STATUS', operator: 'equals', value: 'ACTIVE', logicOperator: 'AND' },
  {
    appliesTo: 'BASE', conditionGroup: 1, conditionOrder: 2, attributeCode: 'REGION', operator: 'in', value: '["EU","US"]', logicOperator: 'AND',
    attributeDimension: { relationshipPath: [{ relationshipCode: 'FUND_TO_MANAGER', direction: 'UP', recursive: false }] },
  },
];

describe('population filter conditions', () => {
  it('round-trips through the builder rows, keeping the relationship path', () => {
    const builder = conditionsFromInput(rows);
    assert.deepEqual(builder[1].attributePath, [{ relationshipCode: 'FUND_TO_MANAGER', direction: 'UP' }]);
    assert.equal(sameConditions(conditionsToInput(builder), rows.map((r) => JSON.parse(JSON.stringify(r)))), true);
  });

  it('drops lines with no attribute and turns a plain list into JSON', () => {
    const builder = conditionsFromInput([{ attributeCode: 'REGION', operator: 'in', value: 'EU, US' }, { attributeCode: '' }]);
    const out = conditionsToInput(builder);
    assert.equal(out.length, 1);
    assert.equal(out[0].value, '["EU","US"]');
  });

  it('says what a filter asks in a line', () => {
    assert.equal(filterSummary(rows), 'STATUS = ACTIVE and REGION (related) in EU,US');
    assert.equal(filterSummary([]), 'No conditions');
  });
});

describe('suggestPopulationCode', () => {
  it('turns a name into a code an agent can pass', () => {
    assert.equal(suggestPopulationCode('Active EU funds'), 'ACTIVE_EU_FUNDS');
    assert.equal(suggestPopulationCode('  100% owned! '), '');
    assert.equal(suggestPopulationCode('Funds (open)'), 'FUNDS_OPEN');
  });
});

describe('every filter of several entity types', () => {
  it('asks for each type under a positional alias and reads them back by type', () => {
    const { query, variables } = allPopulationFiltersQuery(['FUND', 'DEAL-X']);
    assert.match(query, /d0: populationFilters\(domainCode: \$c0\)/);
    assert.match(query, /d1: populationFilters\(domainCode: \$c1\)/);
    assert.deepEqual(variables, { c0: 'FUND', c1: 'DEAL-X' });
    const filter = { id: 'f1', domainCode: 'FUND', filterName: 'Active', conditions: [] } as PopulationFilter;
    assert.deepEqual(filtersByDomain(['FUND', 'DEAL-X'], { d0: [filter], d1: null }), { FUND: [filter], 'DEAL-X': [] });
  });

  it('tells the story by entity type, counting types with none', () => {
    const certified = { id: 'f1', domainCode: 'FUND', filterName: 'Active', certifiedAt: '2026-12-01', conditions: rows } as PopulationFilter;
    const draft = { id: 'f2', domainCode: 'FUND', filterName: 'EU', conditions: [] } as PopulationFilter;
    const story = populationFiltersStory(
      [{ domainCode: 'FUND', domainName: 'Funds' }, { domainCode: 'DEAL', domainName: 'Deals' }],
      { FUND: [certified, draft], DEAL: [] },
      { domainCode: 'FUND', filterId: 'f1' },
    );
    assert.deepEqual(story.totals, { filters: 2, certified: 1, notCertified: 1, entityTypesWithFilters: 1, entityTypesWithout: 1 });
    assert.equal(story.byEntityType.length, 1);
    assert.equal(story.open?.name, 'Active');
    assert.equal((story.open as { asks: string }).asks, 'STATUS = ACTIVE and REGION (related) in EU,US');
  });
});
