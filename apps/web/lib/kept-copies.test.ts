import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COPY_MAX_AGE_MS, copyIsGood, copyKey, keptQuestionOf, knowledgeIsNow, readerOf, stableJson } from './kept-copies';

describe('kept copies', () => {
  it('knows which reads are kept questions, from the map the database gives', () => {
    const kept = { OperationsBook: 'OPERATIONS_BOOK', FundRecBoard: 'FUND_REC_BOARD' };
    assert.equal(keptQuestionOf('query OperationsBook($asOfDate: Date) { operationsBook(asOfDate: $asOfDate) }', kept), 'OPERATIONS_BOOK');
    assert.equal(keptQuestionOf('\n  query FundRecBoard($asOfDate: Date) { fundRecBoard }', kept), 'FUND_REC_BOARD');
    assert.equal(keptQuestionOf('query Entity($id: ID) { entity(id: $id) { id } }', kept), null);
    assert.equal(keptQuestionOf('mutation OperationsBook { x }', kept), null);
    assert.equal(keptQuestionOf('query OperationsBook { x }', {}), null);
    assert.equal(keptQuestionOf('query toString { x }', kept), null);
  });

  it('uses a copy only under the same token and the same day', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    const copy = { token: 'OPERATIONS_BOOK:4.120', at: now - 1000, data: { a: 1 } };
    assert.equal(copyIsGood(copy, 'OPERATIONS_BOOK:4.120', now), true);
    assert.equal(copyIsGood(copy, 'OPERATIONS_BOOK:5.121', now), false);
    assert.equal(copyIsGood(copy, null, now), false);
    assert.equal(copyIsGood({ ...copy, at: now - COPY_MAX_AGE_MS }, copy.token, now), false);
    assert.equal(copyIsGood(null, copy.token, now), false);
    // An hour old with nothing changed is still good; yesterday's is not.
    assert.equal(copyIsGood({ ...copy, at: now - 60 * 60 * 1000 }, copy.token, now), true);
    assert.equal(copyIsGood({ ...copy, at: Date.parse('2026-12-17T23:59:00Z') }, copy.token, now), false);
  });

  it('reads only now as now', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    assert.equal(knowledgeIsNow(null, now), true);
    assert.equal(knowledgeIsNow('2026-12-18', now), true);
    assert.equal(knowledgeIsNow('2026-12-17', now), false);
    assert.equal(knowledgeIsNow('2026-12-18T11:00:00Z', now), false);
  });

  it('keys a copy by person, sign-in, view scope and variables in any order', () => {
    assert.equal(stableJson({ b: 1, a: [2, { d: 3, c: null }] }), stableJson({ a: [2, { c: null, d: 3 }], b: 1 }));
    const payload = btoa(JSON.stringify({ sub: 'u1', session_id: 's1' })).replace(/=+$/, '');
    assert.equal(readerOf(`h.${payload}.sig`), 'u1:s1');
    assert.equal(readerOf('not-a-token'), null);
    assert.notEqual(copyKey('u1:s1', null, 'Q', { a: 1 }), copyKey('u1:s1', 'SCOPE', 'Q', { a: 1 }));
    assert.notEqual(copyKey('u1:s1', null, 'Q', { a: 1 }), copyKey('u2:s1', null, 'Q', { a: 1 }));
  });
});
