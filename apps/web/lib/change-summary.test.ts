import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeSummary, plainLabel } from './change-summary';

test('words names and codes', () => {
  assert.equal(plainLabel('create_relationship'), 'Create relationship');
  assert.equal(plainLabel('childEntityId'), 'Child entity ID');
  assert.equal(plainLabel('COVENANT_LEVEL'), 'Covenant level');
});

test('uses the wording the server made', () => {
  const summary = { title: 'Set up 2 covenants on Brightwater', items: [] };
  assert.equal(changeSummary({ tool: 'set_up_covenants', serverName: 'Tapestrai', kind: 'internal', args: {}, summary }), summary);
});

test('lays out any other call as labelled facts', () => {
  const card = changeSummary({
    tool: 'update_thing',
    serverName: 'CRM',
    args: { stage: 'Closed', isHot: false, attributes: { COVENANT_LEVEL: '3.50' }, tags: ['a', 'b'] },
  });
  assert.equal(card.title, 'Update thing in CRM');
  assert.deepEqual(card.items[0].facts, [
    { label: 'Stage', value: 'Closed' },
    { label: 'Is hot', value: 'No' },
    { label: 'Attributes: covenant level', value: '3.50' },
    { label: 'Tags', value: 'a, b' },
  ]);
});
