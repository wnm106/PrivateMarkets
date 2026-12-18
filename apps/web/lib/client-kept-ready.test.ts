import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { choiceOf, warmOfChoice } from '@/components/admin/ClientKeptReady';

describe('Kept ready choices', () => {
  it('shows a client with no choice as following the shared default', () => {
    assert.equal(choiceOf({ clientWarm: null }), 'shared');
    assert.equal(choiceOf({ clientWarm: true }), 'on');
    assert.equal(choiceOf({ clientWarm: false }), 'off');
  });

  it('saves Follow shared as no choice', () => {
    assert.equal(warmOfChoice('shared'), null);
    assert.equal(warmOfChoice('on'), true);
    assert.equal(warmOfChoice('off'), false);
  });
});
