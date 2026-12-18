import { describe, expect, it } from 'vitest';
import { registerAllTools } from '../create-server';
import { mappedPermissionCodes, mappedToolNames, permissionRuleOf } from './tool-capabilities';
import { CallerCapabilities } from './capabilities';

// The catalogue in tenancy.permissions (docs/ROLES.md and the migrations that
// seed it). A rule may only name a right the database knows.
const CATALOGUE = new Set([
  'entity.read', 'entity.write', 'entity.delete', 'entity_access.manage', 'responsibility.manage',
  'feed.manage', 'load.promote', 'job.manage', 'dq.manage',
  'compliance.manage', 'kyc.read', 'kyc.manage', 'kyc.approve', 'kyc.pii.read', 'kyc.sar',
  'accounting.manage', 'accounting.approve',
  'workflow.run', 'workflow.review', 'workflow.manage', 'agent.manage',
  'document.manage', 'report.design', 'surface.manage', 'assistant.connections.manage',
  'view.manage', 'view_scope.manage',
  'user.manage', 'role.manage', 'support.manage', 'client.manage',
]);

describe('tool capability catalogue', () => {
  const registry = registerAllTools();

  it('declares a rule for every registered tool', () => {
    const names = (registry.listTools() as Array<{ name: string }>).map((tool) => tool.name);
    const missing = names.filter((name) => permissionRuleOf(name) === undefined);
    expect(missing).toEqual([]);
    expect(mappedToolNames().filter((name) => !names.includes(name))).toEqual(['web_search']);
  });

  it('names only rights in the database catalogue', () => {
    expect(mappedPermissionCodes().filter((code) => !CATALOGUE.has(code))).toEqual([]);
  });

  it('offers a viewer only the read tools with entity.read and membership-only tools', () => {
    const viewer = CallerCapabilities.forTest(['entity.read'], ['c1']);
    const offered = registry.listTools(undefined, viewer).map((tool: { name: string }) => tool.name);
    expect(offered).toContain('list_entities');
    expect(offered).toContain('get_app_guide');
    expect(offered).not.toContain('create_entity');
    expect(offered).not.toContain('promote_load_batch');
    expect(offered).not.toContain('create_compliance_rule');
    expect(offered).not.toContain('decide_kyc_case');
    expect(offered).not.toContain('start_workflow_run');
  });

  it('offers a data steward the staging tools, and only load.promote the live load tools', () => {
    const steward = CallerCapabilities.forTest(['entity.read', 'entity.write', 'dq.manage', 'load.promote'], ['c1']);
    const names = registry.listTools(undefined, steward).map((tool: { name: string }) => tool.name);
    expect(names).toContain('stage_position_file_import');
    expect(names).toContain('promote_load_batch');
    expect(names).toContain('resolve_dq_exception');

    const noPromote = CallerCapabilities.forTest(['entity.read', 'entity.write', 'dq.manage'], ['c1']);
    const without = registry.listTools(undefined, noPromote).map((tool: { name: string }) => tool.name);
    expect(without).toContain('stage_position_file_import');
    expect(without).not.toContain('promote_load_batch');
    expect(without).not.toContain('run_load_session');
  });

  it('offers a KYC manager the case decisions the database lets them make, and a reader only the reads', () => {
    const manager = CallerCapabilities.forTest(['kyc.read', 'kyc.manage'], ['c1']);
    const managerNames = registry.listTools(undefined, manager).map((tool: { name: string }) => tool.name);
    expect(managerNames).toContain('open_kyc_case');
    expect(managerNames).toContain('decide_kyc_case');
    expect(managerNames).toContain('decide_aml_alert');
    expect(permissionRuleOf('decide_aml_alert')?.note).toMatch(/kyc\.sar/);
    const reader = CallerCapabilities.forTest(['kyc.read'], ['c1']);
    const readerNames = registry.listTools(undefined, reader).map((tool: { name: string }) => tool.name);
    expect(readerNames).toContain('get_kyc_case_plan');
    expect(readerNames).not.toContain('open_kyc_case');
    expect(readerNames).not.toContain('decide_kyc_case');
  });

  it('refuses a direct execution of a tool the caller may not use', async () => {
    const viewer = CallerCapabilities.forTest(['entity.read'], ['c1']);
    await expect(registry.executeTool('create_entity', {}, { rpc: async () => ({ data: null, error: null }) } as never, viewer))
      .rejects.toThrow(/Create and edit records|entity\.write|permission/);
  });

  it('offers view design rights, view scopes to view_scope.manage or role.manage, and certification only to platform staff', () => {
    const manager = CallerCapabilities.forTest(['role.manage'], ['c1']);
    const designer = CallerCapabilities.forTest(['entity.read', 'view.manage', 'view_scope.manage'], ['c1']);
    const staff = CallerCapabilities.forTest([], ['c1'], true);
    const plain = CallerCapabilities.forTest(['entity.read'], ['c1']);
    const managerNames = registry.listTools(undefined, manager).map((tool: { name: string }) => tool.name);
    expect(managerNames).toEqual(expect.arrayContaining(['save_view_scope', 'delete_view_scope']));
    expect(managerNames).not.toContain('certify_population_filter');
    const designerNames = registry.listTools(undefined, designer).map((tool: { name: string }) => tool.name);
    expect(designerNames).toEqual(expect.arrayContaining(['save_entity_view', 'delete_entity_view', 'save_population_filter', 'save_view_scope']));
    expect(designerNames).not.toContain('certify_population_filter');
    expect(registry.listTools(undefined, staff).map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(['save_view_scope', 'certify_population_filter']));
    const plainNames = registry.listTools(undefined, plain).map((tool: { name: string }) => tool.name);
    expect(plainNames).not.toContain('save_entity_view');
    expect(plainNames).not.toContain('save_population_filter');
    expect(plainNames).not.toContain('save_view_scope');
    expect(plainNames).not.toContain('certify_population_filter');
    expect(plainNames).toContain('list_entity_views');
  });
});
