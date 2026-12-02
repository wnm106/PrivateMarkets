import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCalcExpression, workedCalcLines, type CalcText } from './calc-worked';

const ref = (code: string) => ({ ref: code });
const op = (name: string, left: unknown, right: unknown) => ({ op: name, args: [left, right] });
const names: CalcText = { operand: (code) => code, constant: (literal) => literal };

test('a sum is one term to a line', () => {
  const expr = op('add', op('add', ref('SM'), ref('RD')), ref('GA'));
  assert.equal(describeCalcExpression(expr, names), 'SM + RD + GA');
  assert.deepEqual(workedCalcLines(expr, names), [
    { op: '', text: 'SM' },
    { op: '+', text: 'RD' },
    { op: '+', text: 'GA' },
  ]);
});

test('a group that changes the result is bracketed', () => {
  const expr = op('mul', op('add', ref('A'), ref('B')), ref('C'));
  assert.equal(describeCalcExpression(expr, names), '(A + B) × C');
  assert.deepEqual(workedCalcLines(expr, names), [
    { op: '', text: '(A + B)' },
    { op: '×', text: 'C' },
  ]);
});

test('a group after a minus stays one bracketed line; after a plus it unrolls', () => {
  const minus = op('sub', ref('A'), op('add', ref('B'), ref('C')));
  assert.equal(describeCalcExpression(minus, names), 'A − (B + C)');
  assert.deepEqual(workedCalcLines(minus, names), [
    { op: '', text: 'A' },
    { op: '−', text: '(B + C)' },
  ]);
  const plus = op('add', ref('A'), op('sub', ref('B'), ref('C')));
  assert.deepEqual(workedCalcLines(plus, names).map((line) => `${line.op}${line.text}`), ['A', '+B', '−C']);
});

test('a product inside a sum keeps its own line without brackets', () => {
  const expr = op('sub', ref('A'), op('mul', ref('B'), { const: '2' }));
  assert.deepEqual(workedCalcLines(expr, names), [
    { op: '', text: 'A' },
    { op: '−', text: 'B × 2' },
  ]);
});

test('a single input or a function is one line', () => {
  assert.deepEqual(workedCalcLines(ref('A'), names), [{ op: '', text: 'A' }]);
  assert.deepEqual(workedCalcLines({ fn: 'max', args: [ref('A'), ref('B')] }, names), [{ op: '', text: 'max(A, B)' }]);
});
