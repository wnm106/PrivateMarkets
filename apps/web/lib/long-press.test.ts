import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LONG_PRESS_SLOP_PX, movedTooFar } from './long-press';

describe('long press', () => {
  it('keeps a hold that drifts less than the slop', () => {
    assert.equal(movedTooFar({ x: 100, y: 100 }, { x: 106, y: 106 }), false);
    assert.equal(movedTooFar({ x: 100, y: 100 }, { x: 100 + LONG_PRESS_SLOP_PX, y: 100 }), false);
  });

  it('drops a hold that turns into a scroll', () => {
    assert.equal(movedTooFar({ x: 100, y: 100 }, { x: 100, y: 112 }), true);
    assert.equal(movedTooFar({ x: 100, y: 100 }, { x: 108, y: 108 }), true);
  });
});
