import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import { readSearchResponse } from './web-search-tool';
import { toolRegistry } from './chat-tools';

describe('readSearchResponse', () => {
  it('reads the answer, cited sources first, and the queries run', () => {
    const content = [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'acme fund close' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 's1',
        content: [
          { type: 'web_search_result', url: 'https://a.example/1', title: 'A', page_age: 'May 1, 2026', encrypted_content: 'x' },
          { type: 'web_search_result', url: 'https://b.example/2', title: 'B', page_age: null, encrypted_content: 'x' },
        ],
      },
      { type: 'text', text: 'Acme closed its fund ', citations: null },
      {
        type: 'text',
        text: 'at $2bn.',
        citations: [{ type: 'web_search_result_location', url: 'https://b.example/2', title: 'B', cited_text: '$2bn', encrypted_index: 'i' }],
      },
    ] as unknown as Anthropic.Beta.BetaContentBlock[];
    const read = readSearchResponse(content);
    assert.equal(read.answer, 'Acme closed its fund at $2bn.');
    assert.deepEqual(read.searches, ['acme fund close']);
    assert.deepEqual(read.sources.map((source) => source.url), ['https://b.example/2', 'https://a.example/1']);
    assert.equal(read.sources[1].pageAge, 'May 1, 2026');
    assert.deepEqual(read.errors, []);
  });

  it('reports a search error instead of results', () => {
    const content = [
      { type: 'web_search_tool_result', tool_use_id: 's1', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } },
    ] as unknown as Anthropic.Beta.BetaContentBlock[];
    const read = readSearchResponse(content);
    assert.deepEqual(read.sources, []);
    assert.deepEqual(read.errors, ['max_uses_exceeded']);
  });
});

describe('web_search in the assistant', () => {
  it('is a read the general assistant has, and the import assistant does not', () => {
    assert.equal(toolRegistry.effectOf('web_search'), 'read');
    assert.ok(toolRegistry.listToolsForClaude('general').some((tool) => tool.name === 'web_search'));
    assert.ok(!toolRegistry.listToolsForGemini('import').some((tool) => tool.name === 'web_search'));
  });
});
