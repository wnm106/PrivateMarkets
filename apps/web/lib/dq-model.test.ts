import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainLabel } from './dq-model';

test('a client name wins over the catalog code', () => {
  assert.equal(domainLabel('FUND', { FUND: 'Portfolio' }), 'Portfolio');
});

test('a client name is found whatever case the code is written in', () => {
  assert.equal(domainLabel('fund', { FUND: 'Portfolio' }), 'Portfolio');
});

test('a type with no client name is title-cased from its code', () => {
  assert.equal(domainLabel('STATEMENT_PERIOD'), 'Statement Period');
  assert.equal(domainLabel('STATEMENT_PERIOD', { FUND: 'Portfolio' }), 'Statement Period');
});

test('no type reads as a dash', () => {
  assert.equal(domainLabel(null), '—');
  assert.equal(domainLabel(''), '—');
});
