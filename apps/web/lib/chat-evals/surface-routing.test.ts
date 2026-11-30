import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkCase, figuresIn, figuresOf, grounded } from './surface-routing';

const testCase = { name: 'deal', question: 'How is syndication going on Project Halyard?', recordName: 'Project Halyard', expectSurface: true, surfaceName: 'Deal page' };
const surface = { surface: 'Deal page', found: true, tabs: { syndicate: { data: { facility: 200_000_000, ourHold: 118_200_000, gap: 1_804_365, sharePct: 0.0421 } } } };
const answer = 'On [Project Halyard](entity:DEAL/01efe515-0682-455c-8932-606914a0e81b), $1.80M of the $200.00M facility is still to place; our hold is $118.20M (4.21%). Close is 2026-11-30, in 2 days.';

describe('surface routing eval', () => {
  it('reads the figures an answer quotes, not its ids, dates or small counts', () => {
    assert.deepEqual(figuresIn(answer), [1_800_000, 200_000_000, 118_200_000, 4.21]);
    assert.deepEqual(figuresIn('2.97x against 3.25x, 278 points, 6.20%'), [2.97, 3.25, 278, 6.2]);
  });

  it('matches a figure to the surface allowing for rounding and percent forms', () => {
    const source = figuresOf(surface.tabs);
    assert.equal(grounded(1_800_000, source), true);
    assert.equal(grounded(4.21, source), true);
    assert.equal(grounded(7_500_000, source), false);
  });

  it('reads figures a surface publishes as text', () => {
    const source = figuresOf({ deployed: '$310.7M', velocity: '1.01x', label: 'Secondaries' });
    assert.equal(grounded(310_700_000, source), true);
    assert.equal(grounded(1.01, source), true);
  });

  it('passes a surface answer and fails one that skipped the surface', () => {
    const good = checkCase({
      testCase, answer, recordId: '01efe515-0682-455c-8932-606914a0e81b', surfaceReads: [surface],
      tools: [{ name: 'search_entities', args: {} }, { name: 'read_surface', args: { entityId: '01efe515-0682-455c-8932-606914a0e81b' } }],
    });
    assert.equal(good.passed, true, JSON.stringify(good.checks));
    const bad = checkCase({
      testCase, answer, recordId: '01efe515-0682-455c-8932-606914a0e81b', surfaceReads: [],
      tools: [{ name: 'search_entities', args: {} }, { name: 'query_data', args: {} }],
    });
    assert.equal(bad.passed, false);
    assert.equal(bad.checks.find((check) => check.check === 'First data call is read_surface')?.detail, 'query_data');
  });

  it('fails a question across many records that reads one record\'s surface', () => {
    const outcome = checkCase({
      testCase: { name: 'many', question: 'Which funds have the most investors?', expectSurface: false },
      answer: 'Fund I has the most.', recordId: null, surfaceReads: [],
      tools: [{ name: 'read_surface', args: { entityId: 'x' } }],
    });
    assert.equal(outcome.passed, false);
  });
});
