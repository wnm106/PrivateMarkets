import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { followInput, followsByEntity } from './follows';

describe('follows', () => {
  it('finds the follow that holds each entity, leaving out feeds and kinds of change', () => {
    assert.deepEqual(
      followsByEntity([
        { id: 'f-1', subjectType: 'ENTITY', subjectId: 'e-1' },
        { id: 'f-2', subjectType: 'FEED', subjectId: 'feed-1' },
        { id: 'f-3', subjectType: 'KIND', subjectId: null },
      ]),
      { 'e-1': 'f-1' },
    );
  });

  it('follows one entity in the summary', () => {
    assert.deepEqual(followInput('e-1'), { subjectType: 'ENTITY', subjectId: 'e-1', delivery: 'DIGEST' });
  });
});
