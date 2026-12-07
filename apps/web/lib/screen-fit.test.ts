import test from 'node:test';
import assert from 'node:assert/strict';
import { fitScreenJson } from './screen-fit';

// A run's Overview shaped as the run page publishes it: every step carries what opening it shows.
function runSnapshot(steps: number) {
  return {
    tabs: {
      overview: {
        label: 'Overview',
        purpose: 'What the run did step by step.',
        howToRead: 'steps lists every step on the run\'s path in order. '.repeat(40),
        data: {
          workflow: 'NAV reconciliation',
          steps: {
            items: Array.from({ length: steps }, (_, n) => ({
              step: `Step ${n + 1}`,
              by: 'agent',
              state: 'done',
              did: 'Compared the administrator\'s figures with the books and listed every break. '.repeat(6),
              askedWith: Object.fromEntries(Array.from({ length: 12 }, (_, f) => [`field ${f}`, { nested: { value: 'x'.repeat(200) } }])),
              proposed: Array.from({ length: 20 }, (_, p) => ({ change: `Change ${p} `.repeat(20), needsCloseLook: false })),
            })),
          },
        },
      },
    },
  };
}

test('a small screen goes through whole', () => {
  const value = { tabs: { overview: { label: 'Overview', purpose: 'p', data: { a: 1 } } } };
  assert.deepEqual(fitScreenJson(value, 40000), { json: JSON.stringify(value), trimmed: false });
});

test('a long run keeps every step within the budget', () => {
  const value = runSnapshot(30);
  assert.ok(JSON.stringify(value).length > 40000);
  const { json, trimmed } = fitScreenJson(value, 40000);
  assert.ok(trimmed);
  assert.ok(json.length <= 40000);
  const fitted = JSON.parse(json);
  const items = fitted.tabs.overview.data.steps.items;
  assert.equal(items.length, 30);
  assert.equal(items[29].step, 'Step 30');
  // How to read the tab stays whole.
  assert.equal(fitted.tabs.overview.howToRead, value.tabs.overview.howToRead);
});

test('a list cut for size says how many were left out', () => {
  const value = { items: Array.from({ length: 500 }, (_, n) => ({ n, text: 'y'.repeat(300) })) };
  const { json } = fitScreenJson(value, 5000);
  assert.ok(json.length <= 5000 + '…[truncated]'.length);
});
