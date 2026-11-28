import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nextLockState, OPENING, unlocked, unlockProblem } from './lock';

const FIVE_MIN = 5 * 60_000;

describe('Face ID lock', () => {
  it('opens locked', () => {
    assert.equal(OPENING.locked, true);
    assert.equal(nextLockState(OPENING, 'active', 0, FIVE_MIN).locked, true);
  });

  it('covers the page in the app switcher without locking', () => {
    const open = unlocked(OPENING);
    const switcher = nextLockState(open, 'inactive', 1000, FIVE_MIN);
    assert.deepEqual([switcher.locked, switcher.covered], [false, true]);
    const back = nextLockState(switcher, 'active', 2000, FIVE_MIN);
    assert.deepEqual([back.locked, back.covered], [false, false]);
  });

  it('does not lock again when the Face ID prompt itself closes', () => {
    // The prompt makes the app inactive, then active, with no background in between.
    const prompting = nextLockState(OPENING, 'inactive', 0, 0);
    const open = unlocked(prompting);
    assert.equal(nextLockState(open, 'active', 10, 0).locked, false);
  });

  it('locks after the app sits in the background too long', () => {
    const away = nextLockState(nextLockState(unlocked(OPENING), 'inactive', 0, FIVE_MIN), 'background', 0, FIVE_MIN);
    assert.equal(nextLockState(away, 'active', FIVE_MIN - 1, FIVE_MIN).locked, false);
    assert.equal(nextLockState(away, 'active', FIVE_MIN, FIVE_MIN).locked, true);
  });

  it('times the background from when it started', () => {
    let state = nextLockState(unlocked(OPENING), 'background', 0, FIVE_MIN);
    state = nextLockState(state, 'background', FIVE_MIN - 10, FIVE_MIN);
    assert.equal(nextLockState(state, 'active', FIVE_MIN, FIVE_MIN).locked, true);
  });

  it('explains a failure only when the person can act on it', () => {
    assert.equal(unlockProblem('user_cancel'), null);
    assert.match(unlockProblem('passcode_not_set') || '', /passcode/);
    assert.match(unlockProblem('lockout') || '', /locked/);
    assert.ok(unlockProblem('authentication_failed'));
  });
});
