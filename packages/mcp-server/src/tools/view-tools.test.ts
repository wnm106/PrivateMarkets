import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ToolRegistry } from '../lib/tool-registry';
import { registerViewTools } from './view-tools';

const registry = new ToolRegistry();
registerViewTools(registry);
const tool = (name: string) => (registry as any).tools.get(name);
const run = (name: string, args: any, db: any) => tool(name).execute(args, db);

const draftView = {
  domainCode: 'POSITION',
  viewName: 'Total Portfolio Overview',
  description: 'Positions with security and deal details',
  columns: [
    { field: 'entity_name' },
    { field: 'MARKET_VALUE', label: 'Market value', section: 'Key position details' },
    { field: 'sec.PRICE', label: 'Security price', section: 'Security' },
  ],
  lookups: [{ alias: 'sec', domainCode: 'SECURITY', relationshipCode: 'POSITION_SECURITY', direction: 'UP', label: 'Security' }],
  sort: [{ field: 'MARKET_VALUE', dir: 'desc' }],
  facets: [{ field: 'sec.MOODYS_INDUSTRY_CODE', label: 'Industry' }],
};

const filterInput = {
  domainCode: 'POSITION',
  filterName: 'Direct lending positions',
  populationCode: 'DIRECT_LENDING_POSITIONS',
  description: 'Positions whose fund strategy is direct lending',
  conditions: [{ attributeCode: 'MARKET_VALUE', operator: 'gt', value: '0', conditionGroup: 1, conditionOrder: 1 }],
};

describe('view, filter and scope tools', () => {
  it('are registered with the right effects and every write has a review card', () => {
    for (const name of [
      'list_entity_views', 'get_entity_view', 'validate_entity_view', 'preview_entity_view', 'save_entity_view', 'delete_entity_view',
      'list_population_filters', 'get_population_filter', 'save_population_filter', 'delete_population_filter',
      'certify_population_filter', 'withdraw_population_certification',
      'list_view_scopes', 'get_view_scope', 'save_view_scope', 'delete_view_scope',
      'list_view_scope_role_defaults', 'set_view_scope_role_default', 'get_my_view_scope',
    ]) {
      expect(tool(name), name).toBeTruthy();
    }
    for (const name of ['validate_entity_view', 'preview_entity_view', 'list_entity_views', 'get_entity_view', 'list_population_filters', 'list_view_scopes', 'get_my_view_scope']) {
      expect(registry.effectOf(name), name).toBe('read');
    }
    for (const name of ['save_entity_view', 'delete_entity_view', 'save_population_filter', 'delete_population_filter', 'certify_population_filter', 'withdraw_population_certification', 'save_view_scope', 'delete_view_scope', 'set_view_scope_role_default']) {
      expect(registry.effectOf(name), name).toBe('write');
      expect(typeof tool(name).review, name).toBe('function');
    }
  });

  it('validates a view with the same normalizer the Views page uses', async () => {
    const db = {} as SupabaseClient;
    const good = await run('validate_entity_view', { input: JSON.stringify(draftView) }, db);
    expect(good.valid).toBe(true);
    expect(good.normalized.viewName).toBe('Total Portfolio Overview');
    expect(good.normalized.columns).toHaveLength(3);
    const bad = await run('validate_entity_view', { input: { domainCode: 'POSITION', viewName: '', columns: [] } }, db);
    expect(bad.valid).toBe(false);
    expect(bad.errors.map((error: any) => error.field)).toEqual(expect.arrayContaining(['viewName', 'columns']));
  });

  it('previews a view through reporting.grid and returns limited rows', async () => {
    const requests: any[] = [];
    const db = {
      rpc: async (fn: string, args: any) => {
        if (fn === 'view_scope_for_caller') return { data: { clientId: 'c1', source: 'NONE', everyRecord: true, scopes: [] }, error: null };
        if (fn === 'report_grid') {
          requests.push(args.p_request);
          return {
            data: {
              mode: 'rows', total: 3, matched: 3,
              columns: [{ code: 'entity_name' }, { code: 'MARKET_VALUE' }],
              groupBy: [],
              rows: [{ entity_id: 'e1', entity_name: 'One', MARKET_VALUE: '10' }, { entity_id: 'e2', entity_name: 'Two', MARKET_VALUE: '20' }],
            },
            error: null,
          };
        }
        return { data: null, error: { message: `unexpected rpc ${fn}` } };
      },
    } as unknown as SupabaseClient;
    const result = await run('preview_entity_view', { input: draftView, limit: 2 }, db);
    expect(result.valid).toBe(true);
    expect(result.grid.rows).toHaveLength(2);
    expect(result.grid.total).toBe(3);
    expect(result.grid.truncated).toBe(true);
    expect(requests[0].start).toBe('DOMAIN');
    expect(requests[0].domainCode).toBe('POSITION');
    expect(requests[0].limit).toBe(2);
  });

  it('reviews a view save with its columns and entity type', async () => {
    const db = {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      }),
    } as unknown as SupabaseClient;
    const summary = await tool('save_entity_view').review({ input: JSON.stringify(draftView) }, db);
    expect(summary.title).toMatch(/Create view "Total Portfolio Overview"/);
    expect(summary.items[0].facts).toEqual(expect.arrayContaining([
      { label: 'Entity type', value: 'POSITION' },
      { label: 'Table type', value: 'Records' },
    ]));
    expect(summary.items[0].facts.find((fact: any) => fact.label === 'Columns').value).toContain('sec.PRICE');
  });

  it('creates a saved view for the client the session is working in', async () => {
    const inserted: any[] = [];
    const db = {
      rpc: async (fn: string) => fn === 'my_clients'
        ? { data: [{ client_id: 'c1', is_current: true }], error: null }
        : { data: null, error: null },
      from: (table: string) => {
        if (table === 'entity_views') {
          return {
            insert: (row: any) => {
              inserted.push(row);
              return { select: () => ({ single: async () => ({ data: { id: 'v1', ...row, created_at: 'now' }, error: null }) }) };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;
    const result = await run('save_entity_view', { input: JSON.stringify(draftView) }, db);
    expect(result.saved).toBe(true);
    expect(result.action).toBe('created');
    expect(result.view.viewName).toBe('Total Portfolio Overview');
    expect(result.view.columns).toHaveLength(3);
    expect(inserted[0]).toMatchObject({ client_id: 'c1', domain_code: 'POSITION', view_name: 'Total Portfolio Overview' });
  });

  it('saves a population filter with the normalized definition and returned filter', async () => {
    const db = {
      rpc: async (fn: string) => fn === 'my_clients' ? { data: [{ client_id: 'c1', is_current: true }], error: null } : { data: null, error: null },
      from: () => ({
        insert: (row: any) => ({
          select: () => ({ single: async () => ({ data: { id: 'f1', ...row, created_at: 'now' }, error: null }) }),
        }),
      }),
    } as unknown as SupabaseClient;
    const result = await run('save_population_filter', { input: filterInput }, db);
    expect(result.saved).toBe(true);
    expect(result.action).toBe('created');
    expect(result.filter.populationCode).toBe('DIRECT_LENDING_POSITIONS');
    expect(result.filter.definition).toMatch(/MARKET_VALUE > 0/);
  });

  it('refuses to put an uncertified population in a view scope', async () => {
    const db = {
      from: (table: string) => {
        if (table === 'view_scope_populations') return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
        if (table === 'population_filters') {
          return {
            select: () => ({
              in: async () => ({
                data: [{ id: 'f1', client_id: 'c1', domain_code: 'DEAL', filter_name: 'Direct lending deals', certified_at: null }],
                error: null,
              }),
            }),
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;
    await expect(tool('save_view_scope').review({
      input: { clientId: 'c1', scopeCode: 'DIRECT_LENDING', scopeName: 'Direct Lending', populations: [{ domainCode: 'DEAL', filterId: 'f1' }] },
    }, db)).rejects.toThrow(/certified population/);
  });
});
