import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { totalFigures, type FundSummaryFigures } from '@tapestrai/graphql/src/lib/fund-summaries';
import { totalOf } from '@tapestrai-surfaces/fund-index/src/data';

const fund = (over: Partial<FundSummaryFigures>): FundSummaryFigures => ({
  funds: 1, nav: null, marketValue: 0, positions: 0, cash: null, commitments: null, called: 0, uncalled: null,
  calledPct: null, facilityAvailability: null, dryPowder: 0, breaches: 0, warnings: 0, testsScored: 0, ...over,
});

// The fund list totals the funds a search or filter leaves on screen with its own copy of the
// server's rule, because a surface may not import the server. The two must agree.
describe('fund list totals', () => {
  it('totals the funds shown the same way the server totals a group', () => {
    const rows = [
      fund({ commitments: 100, called: 40, uncalled: 60, nav: 50, cash: 3, dryPowder: 63, breaches: 2, testsScored: 5 }),
      fund({ called: 99, cash: 7, marketValue: 12, positions: 3, facilityAvailability: 10, dryPowder: 17, warnings: 1 }),
      fund({ commitments: 300, called: 30, uncalled: 270, nav: -5, facilityAvailability: -2 }),
      fund({}),
    ];
    for (let n = 0; n <= rows.length; n += 1) {
      assert.deepEqual(totalOf(rows.slice(0, n)), totalFigures(rows.slice(0, n)));
    }
  });
});
