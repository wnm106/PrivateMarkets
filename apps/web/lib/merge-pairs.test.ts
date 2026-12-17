import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factsFor, namesIdentical, judgeLine, parentLine, reasonLines, sharedParent, typePlural, typesInOrder, type Pair } from './merge-pairs';

const harbor = { id: 'd1', entityCode: 'DEAL-1', entityName: 'Project Harbor', domainCode: 'DEAL' };

const pair: Pair = {
  score: 100,
  ruleName: 'Legal entity across types',
  reasons: [
    { algorithm: 'jaro_winkler', label: 'Jaro-Winkler · ENTITY_NAME', leftValue: 'Monthly financials', rightValue: 'Monthly financials', leftAttribute: 'ENTITY_NAME', rightAttribute: 'ENTITY_NAME', similarity: 1, deterministic: false },
    { algorithm: 'jaccard', label: 'Jaccard · ENTITY_NAME', leftValue: 'Monthly financials', rightValue: 'Monthly financials', leftAttribute: 'ENTITY_NAME', rightAttribute: 'ENTITY_NAME', similarity: 1, deterministic: false },
  ],
  fields: [
    { attributeCode: 'REPORT_DUE_DATE', attributeName: 'Due date', survivorValue: '2026-11-30', retiredValue: '2026-12-31', status: 'conflict' },
    { attributeCode: 'LEGAL_NAME', survivorValue: 'A', retiredValue: null, status: 'only_survivor' },
  ],
  left: { id: 'a', entityCode: 'RO-1', entityName: 'Monthly financials', domainCode: 'REPORTING_OBLIGATION', context: { path: [harbor], key: [] } },
  right: { id: 'b', entityCode: 'RO-2', entityName: 'Monthly financials', domainCode: 'REPORTING_OBLIGATION', context: { path: [harbor], key: [] } },
};

test('a pair under one parent says so, and names what differs', () => {
  assert.equal(sharedParent(pair)?.entityName, 'Project Harbor');
  assert.equal(parentLine(pair.left), 'Project Harbor');
  assert.match(judgeLine(pair), /The names are identical, but 1 fact differs/);
});

test('reasons read in words, each once', () => {
  assert.deepEqual(reasonLines(pair), ['Names identical']);
  const loan = (name: string) => name;
  const near: Pair = { ...pair, reasons: [
    { ...pair.reasons[0], leftValue: loan('Tyber (E + 5.00%)'), rightValue: loan('Tyber (S + 5.00%)'), similarity: 0.98 },
    { ...pair.reasons[1], leftValue: loan('Tyber (E + 5.00%)'), rightValue: loan('Tyber (S + 5.00%)'), similarity: 1 },
  ] };
  assert.deepEqual(reasonLines(near), ['Names 98% alike (Jaro-Winkler)']);
  assert.equal(namesIdentical(near), false);
  const keyed: Pair = { ...pair, reasons: [{ ...pair.reasons[0], deterministic: true, algorithm: 'exact', leftAttribute: 'CUSIP', leftValue: '12345X' }] };
  assert.deepEqual(reasonLines(keyed), ['Same CUSIP: 12345X']);
});

test('facts follow which record is kept', () => {
  const [due, name] = factsFor(pair, false);
  assert.deepEqual([due.name, due.keep, due.retire, due.differs], ['Due date', '2026-12-31', '2026-11-30', true]);
  assert.deepEqual([name.name, name.keep, name.retire, name.only], ['Legal name', null, 'A', true]);
});

test('types are listed with very likely pairs first, and named in the plural', () => {
  const other = { ...pair, left: { ...pair.left, domainCode: 'SECURITY' } };
  assert.deepEqual(typesInOrder([pair, other], (item) => item.left.domainCode === 'SECURITY'), ['SECURITY', 'REPORTING_OBLIGATION']);
  assert.equal(typePlural('REPORTING_OBLIGATION'), 'Reporting Obligations');
  assert.equal(typePlural('CAPITAL_ACTIVITY'), 'Capital Activities');
  assert.equal(typePlural('SECURITY'), 'Securities');
});
