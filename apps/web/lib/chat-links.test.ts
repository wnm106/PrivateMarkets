import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KnownLinks, unlinkUnread } from './chat-links';

describe('web links in an answer', () => {
  const known = new KnownLinks();
  known.add({ found: true, sources: [{ title: 'KBRA', url: 'https://www.kbra.com/publications/abc/' }] });
  known.add('see https://Example.com/page#part.');

  it('keeps a link a tool result returned', () => {
    const text = '{"text":"KBRA","href":"https://www.kbra.com/publications/abc"} and [page](https://example.com/page)';
    assert.deepEqual(unlinkUnread(text, known), { text, removed: [] });
  });

  it('removes a link no tool returned and keeps its text', () => {
    const out = unlinkUnread('{"text":"Moody\'s","href":"https://moodys.com/made-up"} and [PitchBook](https://pitchbook.com/x)', known);
    assert.equal(out.text, '{"text":"Moody\'s","href": ""} and PitchBook');
    assert.deepEqual(out.removed, ['https://moodys.com/made-up', 'https://pitchbook.com/x']);
  });

  it('leaves links inside the app alone', () => {
    const text = '{"text":"Acme","href":"entity:FUND/f1"} [run](/workflows/runs/r1)';
    assert.equal(unlinkUnread(text, new KnownLinks()).text, text);
  });
});
