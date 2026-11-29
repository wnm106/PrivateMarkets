import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '../lib/tool-registry';
import { registerDQRuleTools } from './dq-rule-tools';
import { registerWorkflowTools } from './workflow-tools';

type Call = { table?: string; rpc?: string; args?: any; insert?: any };

/** A stand-in database client that records what was written and answers from a script. */
function fake(script: { rpc?: Record<string, any>; tables?: Record<string, any> }) {
  const calls: Call[] = [];
  const client: any = {
    schema: () => client,
    rpc: async (name: string, args: any) => {
      calls.push({ rpc: name, args });
      const answer = script.rpc?.[name];
      return typeof answer === 'function' ? answer(args) : { data: answer ?? null, error: null };
    },
    from: (table: string) => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        ilike: () => builder,
        range: () => builder,
        maybeSingle: async () => ({ data: script.tables?.[table] ?? null, error: null }),
        single: async () => ({ data: script.tables?.[`${table}:inserted`] ?? script.tables?.[table] ?? null, error: null }),
        insert: (row: any) => { calls.push({ table, insert: row }); return builder; },
        then: (resolve: any) => {
          const data = script.tables?.[table] ?? [];
          return resolve({ data, error: null, count: Array.isArray(data) ? data.length : null });
        },
      };
      return builder;
    },
  };
  return { client, calls };
}

function registry() {
  const r = new ToolRegistry({} as any);
  registerDQRuleTools(r);
  registerWorkflowTools(r);
  return r;
}

describe('create_dq_rule', () => {
  it('refuses a rule type or severity the table does not accept, before writing anything', async () => {
    const { client, calls } = fake({});
    const base = { ruleCode: 'NEG_PRICE', ruleName: 'Negative price', domainCode: 'POSITION', ruleExpression: 'price < 0' };
    await expect(registry().executeTool('create_dq_rule', { ...base, ruleType: 'MAGIC', severity: 'HIGH' }, client)).rejects.toThrow(/ruleType/);
    await expect(registry().executeTool('create_dq_rule', { ...base, ruleType: 'VALIDITY', severity: 'URGENT' }, client)).rejects.toThrow(/severity/);
    expect(calls.filter((call) => call.insert)).toHaveLength(0);
  });

  it('saves through dq_rule_save as the caller\'s client\'s rule unless asked for a shared one', async () => {
    const saved = { id: 'r1', rule_code: 'NEG_PRICE', rule_name: 'Negative price', domain_code: 'POSITION', rule_type: 'VALIDITY', rule_severity: 'HIGH', rule_expression: 'price < 0', is_active: true, client_id: 'c1', can_change: true };
    const { client, calls } = fake({ rpc: { dq_rule_save: saved } });
    const result = await registry().executeTool('create_dq_rule', { ruleCode: 'NEG_PRICE', ruleName: 'Negative price', domainCode: 'POSITION', ruleType: 'VALIDITY', severity: 'HIGH', ruleExpression: 'price < 0' }, client);
    expect(calls.find((call) => call.rpc === 'dq_rule_save')?.args).toMatchObject({ p_id: null, p_scope: 'CLIENT', p_rule_code: 'NEG_PRICE', p_rule_expression: 'price < 0', p_severity: 'HIGH' });
    expect((result as any).rule).toMatchObject({ failsWhen: 'price < 0', scope: 'CLIENT' });
    await registry().executeTool('create_dq_rule', { ruleCode: 'NEG_PRICE', ruleName: 'n', domainCode: 'POSITION', ruleType: 'VALIDITY', severity: 'HIGH', ruleExpression: 'price < 0', scope: 'SHARED' }, client);
    expect(calls.filter((call) => call.rpc === 'dq_rule_save')[1].args.p_scope).toBe('SHARED');
  });
});

describe('save_dq_rule and set_dq_rule_for_client', () => {
  const rules = [
    { id: 'own', rule_code: 'OUR_NAV', client_id: 'c1' },
    { id: 'shared', rule_code: 'FUND_NAV_NOT_NULL', client_id: null },
  ];

  it('changes a client rule, refuses a shared one, and switches a shared one off for the client', async () => {
    const { client, calls } = fake({ rpc: { dq_rules_for_client: rules, dq_rule_save: { id: 'own', client_id: 'c1' }, dq_rule_set_for_client: { id: 'shared', off_for_client: true } } });
    await registry().executeTool('save_dq_rule', { ruleCode: 'our_nav', severity: 'CRITICAL' }, client);
    expect(calls.find((call) => call.rpc === 'dq_rule_save')?.args).toMatchObject({ p_id: 'own', p_scope: null, p_severity: 'CRITICAL', p_rule_code: null });
    await expect(registry().executeTool('save_dq_rule', { ruleCode: 'FUND_NAV_NOT_NULL', severity: 'LOW' }, client)).rejects.toThrow(/shared rule/);
    await expect(registry().executeTool('save_dq_rule', { ruleCode: 'NEW_ONE' }, client)).rejects.toThrow(/needs ruleName/);
    const result: any = await registry().executeTool('set_dq_rule_for_client', { ruleCode: 'FUND_NAV_NOT_NULL', active: false, reason: 'Ours is stricter' }, client);
    expect(calls.find((call) => call.rpc === 'dq_rule_set_for_client')?.args).toMatchObject({ p_rule_id: 'shared', p_active: false, p_reason: 'Ours is stricter' });
    expect(result.rule.switchedOffForClient).toBe(true);
  });

  it('declares that both change data, so the chat holds them for the person', () => {
    const r = registry();
    expect(r.effectOf('save_dq_rule')).toBe('write');
    expect(r.effectOf('set_dq_rule_for_client')).toBe('write');
    expect(r.effectOf('analyze_attribute_values')).toBe('read');
  });
});

describe('preview_dq_rule', () => {
  it('tries the expression on every record, and reports one the database refuses', async () => {
    const { client } = fake({ rpc: { dq_rule_preview: () => ({ data: null, error: { message: 'column "prce" does not exist' } }) } });
    const result: any = await registry().executeTool('preview_dq_rule', { domainCode: 'POSITION', ruleExpression: 'prce < 0' }, client);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/does not exist/);
  });

  it('warns when every record fails, which usually means the expression is the wrong way round', async () => {
    const { client } = fake({ rpc: { dq_rule_preview: { total: 2, failed: 2, rows: [{ entityCode: 'P1', entityName: 'One', actualValue: 'price=4' }] } } });
    const result: any = await registry().executeTool('preview_dq_rule', { domainCode: 'POSITION', ruleExpression: 'price >= 0' }, client);
    expect(result).toMatchObject({ valid: true, population: 'ALL', sampled: 2, wouldFail: 2, examples: [{ code: 'P1', value: 'price=4' }] });
    expect(result.note).toMatch(/wrong way round/);
  });

  it('falls back to a random sample, and says so, when the whole population takes too long', async () => {
    const { client } = fake({
      tables: { master_entities: [{ id: 'e1', entity_code: 'P1', entity_name: 'One' }, { id: 'e2', entity_code: 'P2', entity_name: 'Two' }] },
      rpc: { dq_rule_preview: () => ({ data: null, error: { message: 'canceling statement due to statement timeout' } }), failure_predicate_matches: true },
    });
    const result: any = await registry().executeTool('preview_dq_rule', { domainCode: 'POSITION', ruleExpression: 'price < 0' }, client);
    expect(result).toMatchObject({ valid: true, population: 'SAMPLE', sampled: 2, wouldFail: 2 });
    expect(result.note).toMatch(/random sample/);
  });
});

describe('analyze_attribute_values', () => {
  it('reads every record through the shared reader and profiles them all', async () => {
    const records = Array.from({ length: 3 }, (_, i) => ({ id: `e${i}`, entity_code: `F${i}`, entity_name: `Fund ${i}` }));
    const { client, calls } = fake({
      tables: { attribute_register: [{ id: 'a-nav', attribute_code: 'NAV', data_type: 'NUMBER' }], master_entities: records },
      rpc: { winning_attribute_values: (args: any) => ({ data: args.p_entity_ids.slice(0, 2).map((id: string, i: number) => ({ entity_id: id, attribute_id: 'a-nav', golden_value: String(100 * (i + 1)), golden_value_numeric: 100 * (i + 1) })), error: null }) },
    });
    const result: any = await registry().executeTool('analyze_attribute_values', { domainCode: 'fund', attributeCode: 'NAV' }, client);
    expect(calls.find((call) => call.rpc === 'winning_attribute_values')?.args.p_entity_ids).toEqual(['e0', 'e1', 'e2']);
    expect(result).toMatchObject({ domainCode: 'FUND', records: 3, populated: 2, missing: 1, numeric: { min: 100, max: 200 } });
    expect(result.missingExamples[0].entityCode).toBe('F2');
  });
});

describe('start_workflow_run', () => {
  const published = { id: 'w1', workflow_name: 'Quarterly close', published_version: 3, graph: { nodes: [] } };

  it('will not start a workflow that is not published', async () => {
    const { client, calls } = fake({
      rpc: { current_client_ids: ['c1'], workflow_get: { ...published, published_version: null } },
    });
    await expect(registry().executeTool('start_workflow_run', { workflowId: 'w1' }, client)).rejects.toThrow(/not published/);
    expect(calls.some((call) => call.rpc === 'workflow_run_start')).toBe(false);
  });

  it('will not start without a client', async () => {
    const { client } = fake({ rpc: { current_client_ids: [] } });
    await expect(registry().executeTool('start_workflow_run', { workflowId: 'w1' }, client)).rejects.toThrow(/client/i);
  });

  it('starts a published workflow once and returns the run', async () => {
    const { client, calls } = fake({
      rpc: { current_client_ids: ['c1'], workflow_get: published, workflow_run_start: 'run-9', workflow_run_get: { status: 'QUEUED' } },
    });
    const result: any = await registry().executeTool('start_workflow_run', { workflowId: 'w1', input: {} }, client);
    expect(result).toMatchObject({ started: true, runId: 'run-9', status: 'QUEUED', version: 3 });
    expect(calls.filter((call) => call.rpc === 'workflow_run_start')).toHaveLength(1);
    expect(calls.find((call) => call.rpc === 'workflow_run_start')?.args).toMatchObject({ p_workflow_id: 'w1', p_client_id: 'c1' });
  });
});
