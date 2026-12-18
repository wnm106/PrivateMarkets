import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CallerCapabilities,
  capabilityPromptBlock,
  resolveCallerCapabilities,
  ToolNotAllowedError,
  toolNotAllowedMessage,
  toolNotAllowedReason,
} from './capabilities';

function rpcClient(result: { data: unknown; error: unknown } | Error) {
  const rpc = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  const schema = vi.fn(() => ({ rpc }));
  return { client: { schema } as unknown as SupabaseClient, schema, rpc };
}

describe('CallerCapabilities', () => {
  it('reads which rights are held in each client and answers per client or across them', () => {
    const caps = CallerCapabilities.fromRows([
      { client_id: 'c1', permission_code: 'entity.read', label: 'Read records', allowed: true },
      { client_id: 'c1', permission_code: 'entity.write', label: 'Create and edit records', allowed: false },
      { client_id: 'c2', permission_code: 'entity.read', label: 'Read records', allowed: true },
      { client_id: 'c2', permission_code: 'entity.write', label: 'Create and edit records', allowed: true },
    ]);
    expect(caps.resolved).toBe(true);
    expect(caps.clientIds).toEqual(['c1', 'c2']);
    expect(caps.allows('entity.read')).toBe(true);
    expect(caps.allows('entity.write')).toBe(true);
    expect(caps.allows('entity.write', 'c1')).toBe(false);
    expect(caps.allows('entity.write', 'c2')).toBe(true);
    expect(caps.allows('load.promote')).toBe(false);
    expect(caps.allows(null)).toBe(true);
    expect(caps.labelOf('entity.write')).toBe('Create and edit records');
  });

  it('ignores rows for another client when a client was requested', () => {
    const caps = CallerCapabilities.fromRows([
      { client_id: 'other', permission_code: 'entity.write', allowed: true },
    ], 'wanted');
    expect(caps.allows('entity.write')).toBe(false);
    expect(caps.clientIds).toEqual([]);
  });

  it('fails closed when the capability read fails', async () => {
    const { client, schema, rpc } = rpcClient({ data: null, error: { message: 'boom' } });
    const caps = await resolveCallerCapabilities(client, 'c1');
    expect(schema).toHaveBeenCalledWith('tenancy');
    expect(rpc).toHaveBeenCalledWith('my_capabilities', { p_client_id: 'c1' });
    expect(caps.resolved).toBe(false);
    expect(caps.allows('entity.read')).toBe(false);
    expect(caps.allows(null)).toBe(true);
    expect(capabilityPromptBlock(caps, ['entity.read'])).toMatch(/permissions could not be checked/);
  });

  it('reads through tenancy.my_capabilities as the caller', async () => {
    const { client, rpc } = rpcClient({
      data: [{ client_id: 'c1', permission_code: 'entity.read', label: 'Read records', allowed: true }],
      error: null,
    });
    const caps = await resolveCallerCapabilities(client, 'c1');
    expect(rpc).toHaveBeenCalledWith('my_capabilities', { p_client_id: 'c1' });
    expect(caps.resolved).toBe(true);
    expect(caps.allows('entity.read')).toBe(true);
  });

  it('falls back to has_permission before the my_capabilities migration is applied', async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'my_capabilities') return { data: null, error: { message: 'Could not find the function tenancy.my_capabilities' } };
      if (fn === 'current_client_ids') return { data: [{ current_client_ids: 'c1' }], error: null };
      if (fn === 'has_permission') return { data: args.p_permission_code === 'entity.read', error: null };
      return { data: null, error: { message: 'unexpected' } };
    });
    const from = vi.fn(() => ({
      select: () => ({
        order: async () => ({
          data: [
            { permission_code: 'entity.read', area: 'Records', label: 'Read records', description: 'Read records', sort_order: 110 },
            { permission_code: 'entity.write', area: 'Records', label: 'Create and edit records', description: 'Create and edit records', sort_order: 120 },
          ],
          error: null,
        }),
      }),
    }));
    const client = { schema: () => ({ rpc, from }) } as unknown as SupabaseClient;
    const caps = await resolveCallerCapabilities(client, 'c1');
    expect(caps.resolved).toBe(true);
    expect(caps.allows('entity.read')).toBe(true);
    expect(caps.allows('entity.write')).toBe(false);
    expect(calls.some((call) => call.fn === 'has_permission')).toBe(true);
  });
});

describe('refusals and model guidance', () => {
  const viewer = CallerCapabilities.fromRows([
    { client_id: 'c1', permission_code: 'entity.read', area: 'Records', label: 'Read records', description: 'Read records', sort_order: 110, allowed: true },
    { client_id: 'c1', permission_code: 'entity.write', area: 'Records', label: 'Create and edit records', description: 'Create and edit records', sort_order: 120, allowed: false },
    { client_id: 'c1', permission_code: 'load.promote', area: 'Data intake', label: 'Promote and revert loads', description: 'Promote and revert loads', sort_order: 220, allowed: false },
  ], 'c1');

  it('names the missing right in a readable refusal', () => {
    const denied = toolNotAllowedReason('create_entity', { permission: 'entity.write' }, viewer);
    expect(denied).toBeInstanceOf(ToolNotAllowedError);
    expect(denied?.message).toContain('"Create and edit records" (entity.write)');
    expect(toolNotAllowedReason('list_entities', { permission: 'entity.read' }, viewer)).toBeNull();
    expect(toolNotAllowedReason('get_app_guide', { permission: null }, viewer)).toBeNull();
  });

  it('tells the model only about rights the person does not hold', () => {
    const prompt = capabilityPromptBlock(viewer, ['entity.write', 'load.promote']);
    expect(prompt).toContain('Create and edit records (entity.write)');
    expect(prompt).toContain('Promote and revert loads (load.promote)');
    expect(prompt).not.toContain('Read records');
    expect(prompt).toContain('Only the tools offered above can be called');
  });

  it('has one refusal message shape for unresolved capabilities', () => {
    expect(toolNotAllowedMessage('create_entity', 'entity.write', 'entity.write', 'unresolved')).toMatch(/could not be checked/);
  });
});
