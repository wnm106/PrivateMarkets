import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dealCheckResults, resultsForAssignedRules, resultsForFund, splitByDeal } from './deal-compliance-view';

const children = new Map([
  ['meridian', [{ fundId: 'onshore' }, { fundId: 'offshore' }]],
]);

describe('resultsForFund', () => {
  it('uses the portfolio score when the portfolio itself was scored', () => {
    const byFund = new Map([
      ['meridian', [{ anchorEntityId: 'meridian' }]],
      ['onshore', [{ anchorEntityId: 'onshore' }]],
    ]);
    assert.deepEqual(resultsForFund('meridian', byFund, children), [{ anchorEntityId: 'meridian' }]);
  });

  it('shows the sleeve scores when the portfolio row is empty', () => {
    const byFund = new Map([
      ['onshore', [{ anchorEntityId: 'onshore' }]],
      ['offshore', [{ anchorEntityId: 'offshore' }]],
    ]);
    assert.deepEqual(
      resultsForFund('meridian', byFund, children).map((row) => row.anchorEntityId),
      ['onshore', 'offshore'],
    );
  });
});

describe('resultsForAssignedRules', () => {
  it('keeps a sleeve rule when the portfolio is scored for a different rule', () => {
    const byFund = new Map([
      ['meridian', [{ anchorEntityId: 'meridian', ruleId: 'issuer' }]],
      ['onshore', [{ anchorEntityId: 'onshore', ruleId: 'sector' }]],
      ['offshore', [{ anchorEntityId: 'offshore', ruleId: 'issuer' }]],
    ]);
    assert.deepEqual(
      resultsForAssignedRules('meridian', byFund, children).map((row) => `${row.ruleId}:${row.anchorEntityId}`),
      ['issuer:meridian', 'sector:onshore'],
    );
  });
});

describe('dealCheckResults', () => {
  const funds = [
    { fundId: 'meridian', level: 'PORTFOLIO' },
    { fundId: 'onshore', level: 'SLEEVE' },
    { fundId: 'offshore', level: 'SLEEVE' },
  ];

  it('does not count a sleeve again when the portfolio score includes it', () => {
    const byFund = new Map([
      ['meridian', [{ anchorEntityId: 'meridian' }]],
      ['onshore', [{ anchorEntityId: 'onshore' }]],
      ['offshore', [{ anchorEntityId: 'offshore' }]],
    ]);
    assert.deepEqual(dealCheckResults(funds, byFund, children), [{ anchorEntityId: 'meridian' }]);
  });

  it('counts the sleeves when the portfolio has no score of its own', () => {
    const byFund = new Map([
      ['onshore', [{ anchorEntityId: 'onshore' }]],
      ['offshore', [{ anchorEntityId: 'offshore' }]],
    ]);
    assert.deepEqual(
      dealCheckResults(funds, byFund, children).map((row) => row.anchorEntityId),
      ['onshore', 'offshore'],
    );
  });
});

describe('splitByDeal', () => {
  const rows = [
    { id: 'issuer-new', ruleId: 'issuer', over: false },
    { id: 'issuer-old', ruleId: 'issuer', over: true },
    { id: 'board', ruleId: 'board', over: true },
    { id: 'seed', ruleId: 'seed', over: true },
    { id: 'gross', ruleId: 'gross', over: false },
    { id: 'fees', ruleId: 'fees', over: false },
  ];

  it('lists every result of a rule the deal moves, then only the other rules already over their limit', () => {
    const split = splitByDeal(rows, new Set(['issuer-new']), (row) => row.over);
    assert.deepEqual(split.moved.map((row) => row.id), ['issuer-new', 'issuer-old']);
    assert.deepEqual(split.outside.map((row) => row.id), ['board', 'seed']);
    assert.equal(split.otherWithin, 2);
  });

  it('treats every rule as the fund as it stands when the deal places nothing on the fund', () => {
    const split = splitByDeal(rows, new Set(), (row) => row.over);
    assert.equal(split.moved.length, 0);
    assert.deepEqual(split.outside.map((row) => row.id), ['issuer-old', 'board', 'seed']);
    assert.equal(split.otherWithin, 2);
  });
});
