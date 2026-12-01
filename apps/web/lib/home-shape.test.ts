import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SHAPE, mergeHomeShape, parseHomeShape, serializeHomeShape } from './home-shape';

test('a missing or unreadable cookie holds the default heights', () => {
  assert.deepEqual(parseHomeShape(undefined), DEFAULT_SHAPE);
  assert.deepEqual(parseHomeShape('nonsense.brief_abc.other_200'), DEFAULT_SHAPE);
});

test('a saved shape reads back as it was written', () => {
  const shape = { heights: { hero: 272, brief: 663, needs: 363, agents: 446, following: 500 }, setup: true };
  assert.deepEqual(parseHomeShape(serializeHomeShape(shape)), shape);
});

test('heights stay within limits', () => {
  const shape = parseHomeShape('brief_99999.needs_1');
  assert.equal(shape.heights.brief, 1600);
  assert.equal(shape.heights.needs, 60);
});

test('a section that was not measured keeps its last height', () => {
  const shape = mergeHomeShape(DEFAULT_SHAPE, { brief: 700.4, agents: 0 }, false);
  assert.equal(shape.heights.brief, 700);
  assert.equal(shape.heights.agents, DEFAULT_SHAPE.heights.agents);
  assert.equal(shape.heights.hero, DEFAULT_SHAPE.heights.hero);
});
