import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { composeProblem, suggestions } from './home-compose';

describe('home composer', () => {
  it('checks the text', () => {
    assert.match(composeProblem('   ') || '', /Type/);
    assert.match(composeProblem('x'.repeat(4001)) || '', /4,000/);
    assert.equal(composeProblem('Reconcile October cash'), null);
  });

  it('suggests questions from what is waiting, three at most', () => {
    const quiet = suggestions(null);
    assert.equal(quiet.length, 3);
    const busy = suggestions({ reviews: 4, proposedChanges: 19, filesWaiting: 0, failures: 3, urgentExceptions: 2 });
    assert.equal(busy.length, 3);
    assert.match(busy[0], /waiting on my decision/);
    assert.match(busy[1], /failed/);
    assert.match(busy[2], /urgent/);
    const some = suggestions({ reviews: 1, proposedChanges: 1, filesWaiting: 0, failures: 0, urgentExceptions: 0 });
    assert.match(some[0], /waiting on my decision/);
    assert.equal(some.length, 3);
  });
});
