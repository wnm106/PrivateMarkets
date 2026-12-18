import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { PAGE_MEMORY_MAX_AGE_MS, forgetPages, recallPage, rememberPage, setPageMemoryReader } from './page-memory';

let who: string | null = 'u1:s1|';
setPageMemoryReader(() => who);

describe('page memory', () => {
  beforeEach(() => {
    forgetPages();
    who = 'u1:s1|';
  });

  it('gives back what was shown for the same ask, in any key order', () => {
    rememberPage('board', { a: 1, b: 2 }, { rows: 3 }, 1000);
    assert.deepEqual(recallPage('board', { b: 2, a: 1 }, 2000), { value: { rows: 3 }, at: 1000 });
    assert.equal(recallPage('board', { a: 1, b: 3 }, 2000), null);
  });

  it('keeps it per person, sign-in and view scope', () => {
    rememberPage('board', {}, 1, 1000);
    who = 'u2:s1|';
    assert.equal(recallPage('board', {}, 1000), null);
    who = 'u1:s1|SCOPE';
    assert.equal(recallPage('board', {}, 1000), null);
    who = 'u1:s1|';
    assert.equal(recallPage('board', {}, 1000)?.value, 1);
  });

  it('forgets after ten minutes, with nobody signed in, and on forgetPages', () => {
    rememberPage('board', {}, 1, 1000);
    assert.equal(recallPage('board', {}, 1000 + PAGE_MEMORY_MAX_AGE_MS), null);
    rememberPage('board', {}, 1, 1000);
    rememberPage('other', {}, 2, 1000);
    forgetPages('board');
    assert.equal(recallPage('board', {}, 1000), null);
    assert.equal(recallPage('other', {}, 1000)?.value, 2);
    who = null;
    rememberPage('none', {}, 1, 1000);
    assert.equal(recallPage('none', {}, 1000), null);
  });
});
