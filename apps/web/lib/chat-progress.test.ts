import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyProgress, splitLines, thoughtLines, thoughtTail, toolStepLabel, type ChatProgressStep } from './chat-progress';
import { joinChunks, mergePart } from './gemini-stream';

describe('applyProgress', () => {
  it('joins a call\'s thinking into one step and starts a new one after a tool', () => {
    let steps: ChatProgressStep[] = [];
    steps = applyProgress(steps, { type: 'thinking', round: 0, delta: '**Finding the fund**\n' });
    steps = applyProgress(steps, { type: 'thinking', round: 0, delta: 'I will search for it.' });
    steps = applyProgress(steps, { type: 'tool', id: 1, label: 'Searching entities · Brightwater', state: 'running' });
    steps = applyProgress(steps, { type: 'tool', id: 1, label: 'Searching entities · Brightwater', state: 'done' });
    steps = applyProgress(steps, { type: 'thinking', round: 1, delta: 'Found it.' });
    assert.deepEqual(steps, [
      { kind: 'thought', round: 0, text: '**Finding the fund**\nI will search for it.' },
      { kind: 'tool', id: 1, label: 'Searching entities · Brightwater', state: 'done' },
      { kind: 'thought', round: 1, text: 'Found it.' },
    ]);
  });
});

describe('thoughtLines', () => {
  it('reads bold titles as the lines', () => {
    assert.deepEqual(thoughtLines('**Finding the fund**\n\nI will search.\n\n**Reading its surface**\n\nThen read.'), ['Finding the fund', 'Reading its surface']);
  });
  it('reads a summary with no titles by its first sentence', () => {
    assert.deepEqual(thoughtLines('The user wants the NAV. I should read the fund.'), ['The user wants the NAV.']);
  });
  it('keeps the last paragraph as the live tail', () => {
    assert.equal(thoughtTail('**Plan**\n\nFirst part.\n\nSecond *part*.'), 'Second part.');
  });
});

describe('toolStepLabel', () => {
  it('names the tool as a verb and what it is about', () => {
    assert.equal(toolStepLabel('search_entities', { query: 'Brightwater' }), 'Searching entities · Brightwater');
    assert.equal(toolStepLabel('read_surface', {}), 'Reading surface');
    assert.equal(toolStepLabel('web_search', { query: 'SOFR today' }), 'Running web search · SOFR today');
  });
  it('reads a JSON query by its domain, never as JSON', () => {
    assert.equal(toolStepLabel('query_data', { query: '{"grain":"entity","start":"DOMAIN","domainCode":"DEAL_TRANCHE"}' }), 'Querying data · deal tranche');
    assert.equal(toolStepLabel('query_data', { query: '{"grain":"entity"}' }), 'Querying data');
  });
  it('shortens a long detail at a word', () => {
    const label = toolStepLabel('search_documents', { query: '"Consolidated Interest Coverage Ratio" "Consolidated Leverage Ratio" "Consolidated Senior"' });
    assert.equal(label, 'Searching documents · "Consolidated Interest Coverage Ratio" "Consolidated Leverage Ratio"…');
  });
});

describe('splitLines', () => {
  it('keeps an unfinished line for the next chunk', () => {
    assert.deepEqual(splitLines('a\nb\npart'), { lines: ['a', 'b'], rest: 'part' });
  });
});

describe('joinChunks', () => {
  it('joins streamed text by kind and keeps function calls whole', () => {
    const joined = joinChunks([
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Plan ', thought: true }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'more', thought: true }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'x', args: {} }, thoughtSignature: 'sig' }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello ' }, { text: 'there' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3 } },
    ]);
    assert.deepEqual(joined, {
      candidates: [{
        content: {
          role: 'model',
          parts: [
            { text: 'Plan more', thought: true },
            { functionCall: { name: 'x', args: {} }, thoughtSignature: 'sig' },
            { text: 'Hello there' },
          ],
        },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 3 },
    });
  });
  it('starts a new part after a signed one', () => {
    const parts: Record<string, any>[] = [];
    mergePart(parts, { text: 'a', thoughtSignature: 's' });
    mergePart(parts, { text: 'b' });
    assert.equal(parts.length, 2);
  });
});
