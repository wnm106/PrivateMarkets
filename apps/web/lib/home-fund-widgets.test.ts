import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ROWS_BY_SIZE, complianceStory, fundsStory, type FundBook, type FundBookRow } from './home-fund-widgets';

const fund = (fundId: string, nav: number, breaches = 0, warnings = 0): FundBookRow => ({
  fundId,
  fundName: fundId.toUpperCase(),
  parentFundId: null,
  nav,
  dryPowder: 0,
  breaches,
  warnings,
  testsScored: 10,
  breachTests: [],
});

const book = (funds: FundBookRow[]): FundBook => ({
  asOfDate: '2026-12-17',
  knowledgeDate: '2026-12-17T23:59:59.999Z',
  funds,
  totals: { funds: funds.length, nav: funds.reduce((t, f) => t + (f.nav ?? 0), 0), dryPowder: 0, breaches: 0, warnings: 0, testsScored: 0 },
  scope: null,
  errors: [],
});

describe('home fund widgets', () => {
  it('lists funds even at the small size, largest first', () => {
    const story = fundsStory(book([fund('a', 1), fund('b', 5), fund('c', 3), fund('d', 4)]), ROWS_BY_SIZE.S);
    assert.deepEqual(story.largest.map((f) => f.fundId), ['b', 'd', 'c']);
    assert.equal(story.funds, 4);
  });

  it('counts every flagged fund, not just the ones listed', () => {
    const funds = [fund('a', 1, 2), fund('b', 1, 0, 1), fund('c', 1, 1), fund('d', 1, 0, 3), fund('e', 1)];
    const story = complianceStory(book(funds), ROWS_BY_SIZE.S);
    assert.equal(story.flagged, 4);
    assert.deepEqual(story.funds.map((f) => f.fundId), ['a', 'c', 'd']);
  });
});
