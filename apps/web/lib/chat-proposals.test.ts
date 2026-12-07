import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractProposals, mergedProposal, withoutProposals } from './chat-proposals';

const fence = '```';
const draft = `${fence}json\n{"dashboardName":"Credit watch","htmlTemplate":"<div>a ${fence} b</div>","dataQueries":[{"key":"q"}],}\n${fence}`;

describe('chat proposals', () => {
  it('finds a proposal whose template holds three backticks, and forgives a trailing comma', () => {
    const found = extractProposals(`Here is the draft.\n\n${draft}\n\nTell me what to change.`);
    assert.equal(found.length, 1);
    assert.equal(found[0].value.dashboardName, 'Credit watch');
    assert.equal(found[0].value.htmlTemplate, `<div>a ${fence} b</div>`);
  });

  it('takes the proposal out of the bubble text and keeps the rest', () => {
    const shown = withoutProposals(`Here is the draft.\n\n${draft}\n\nTell me what to change.`);
    assert.equal(shown, 'Here is the draft.\n\nTell me what to change.');
  });

  it('leaves other code blocks alone', () => {
    const text = `Run this:\n${fence}json\n{"rows": 3}\n${fence}`;
    assert.equal(extractProposals(text).length, 0);
    assert.equal(withoutProposals(text), text);
  });

  it('hides a proposal the reply never finished', () => {
    const shown = withoutProposals(`Draft below.\n${fence}json\n{"dashboardName":"Credit watch","htmlTemplate":"<div`);
    assert.ok(shown.startsWith('Draft below.'));
    assert.ok(!shown.includes('dashboardName'));
    assert.ok(shown.includes('stopped before it was complete'));
  });

  it('lays each revision over the earlier design', () => {
    const merged = mergedProposal([
      { raw: '', value: { dashboardName: 'A', htmlTemplate: '<p>1</p>', dataQueries: [{ key: 'q' }] } },
      { raw: '', value: { htmlTemplate: '<p>2</p>' } },
    ]);
    assert.deepEqual(merged, { dashboardName: 'A', htmlTemplate: '<p>2</p>', dataQueries: [{ key: 'q' }] });
  });
});
