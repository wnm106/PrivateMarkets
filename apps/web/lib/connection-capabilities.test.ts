import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallerCapabilities } from '@tapestrai/mcp-server/src/lib/capabilities';
import { mappedToolNames } from '@tapestrai/mcp-server/src/lib/tool-capabilities';
import { toolRegistry } from './chat-tools';

describe('the in-app assistant follows the same capability rules as MCP', () => {
  it('declares a client-wide right for every tool the chat registers', () => {
    const mapped = new Set(mappedToolNames());
    const unmapped = toolRegistry.listTools().map((tool: { name: string }) => tool.name).filter((name: string) => !mapped.has(name));
    assert.deepEqual(unmapped, []);
  });

  it('offers a viewer only tools they may use', () => {
    const viewer = CallerCapabilities.forTest(['entity.read'], ['c1']);
    const names = toolRegistry.listToolsForClaude('general', viewer).map((tool) => tool.name);
    assert.ok(names.includes('list_entities'));
    assert.ok(names.includes('get_app_guide'));
    assert.ok(!names.includes('create_entity'));
    assert.ok(!names.includes('promote_load_batch'));
    assert.ok(!names.includes('save_narrative'));
    assert.ok(!names.includes('save_entity_view'));
    assert.ok(!names.includes('save_population_filter'));
    assert.ok(!names.includes('save_view_scope'));
    assert.ok(names.includes('list_entity_views'));
  });

  it('offers view design and scope saves to a View Designer', () => {
    const designer = CallerCapabilities.forTest(['entity.read', 'view.manage', 'view_scope.manage'], ['c1']);
    const names = toolRegistry.listToolsForClaude('general', designer).map((tool) => tool.name);
    assert.ok(names.includes('save_entity_view'));
    assert.ok(names.includes('save_population_filter'));
    assert.ok(names.includes('save_view_scope'));
    assert.ok(names.includes('list_entity_views'));
    assert.ok(!names.includes('certify_population_filter'));
  });

  it('refuses a direct call to a tool the caller may not use', async () => {
    const viewer = CallerCapabilities.forTest(['entity.read'], ['c1']);
    await assert.rejects(
      () => toolRegistry.executeTool('create_entity', {}, {} as never, viewer),
      /entity\.write/,
    );
  });
});
