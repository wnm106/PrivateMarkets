import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { familyOrder } from './family-order';

const order = (items: string[], parents: Record<string, string>) =>
  familyOrder(items, (x) => x, new Map(Object.entries(parents))).map((e) => `${'-'.repeat(e.depth)}${e.item}`);

describe('familyOrder', () => {
  it('puts each child right after its parent, keeping the sibling order given', () => {
    assert.deepEqual(order(['b2', 'a', 'b', 'b1', 'c'], { b1: 'b', b2: 'b' }), ['a', 'b', '-b2', '-b1', 'c']);
  });
  it('nests grandchildren', () => {
    assert.deepEqual(order(['g', 'c', 'p'], { c: 'p', g: 'c' }), ['p', '-c', '--g']);
  });
  it('skips a hidden parent to the nearest shown ancestor, else stands at the top', () => {
    assert.deepEqual(order(['g', 'p'], { c: 'p', g: 'c' }), ['p', '-g']);
    assert.deepEqual(order(['c', 'x'], { c: 'p' }), ['c', 'x']);
  });
  it('keeps every row of a loop of parents', () => {
    assert.deepEqual(order(['a', 'b'], { a: 'b', b: 'a' }).map((x) => x.replace(/-/g, '')).sort(), ['a', 'b']);
  });
});
