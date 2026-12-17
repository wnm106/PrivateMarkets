import { describe, expect, it } from 'vitest';
import { registerDqReviewerTools } from './dq-reviewer-tools';
import type { ToolDefinition } from '../lib/types';

/** A Supabase stand-in for the plan: the dashboard, attribute usage, and who misses each required attribute. */
function fakeSupabase(missingByAttribute: Record<string, string[]>, passRecords: Record<string, string[]> | null = null) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'data_quality_dashboard') {
        return {
          data: {
            quality: [{ ruleCode: 'COST_OK', ruleName: 'Cost ok', severity: 'HIGH', domainCode: 'POSITION', attributeCode: 'COST', failingCount: 1, failingEntities: [{ id: 'p1', domainCode: 'POSITION', actualValue: '-1' }] }],
            availability: [
              { attributeCode: 'CCY', attributeName: 'Currency', domainCode: 'POSITION', requiredCount: 10, missingCount: 6 },
              { attributeCode: 'MATURITY', attributeName: 'Maturity', domainCode: 'POSITION', requiredCount: 10, missingCount: 3 },
            ],
          },
          error: null,
        };
      }
      if (fn === 'dq_attribute_usage') return { data: [], error: null };
      if (fn === 'dq_availability_detail') {
        const ids = missingByAttribute[String(args.p_attribute_code)] || [];
        return { data: { missingEntities: ids.map((id) => ({ id, entityCode: id, entityName: id, domainCode: 'POSITION' })) }, error: null };
      }
      if (fn === 'dq_reviewer_pass_records') return passRecords ? { data: passRecords[String(args.p_group_key)] || [], error: null } : { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      return { data: null, error: null };
    },
    schema: () => ({ rpc: async () => ({ data: null, error: null }) }),
    from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
  };
}

function tool(name: string): ToolDefinition {
  const tools = new Map<string, ToolDefinition>();
  registerDqReviewerTools({ registerTool: (made: ToolDefinition) => tools.set(made.name, made) } as never);
  return tools.get(name)!;
}
const planTool = () => tool('get_dq_review_plan');

describe('get_dq_review_plan', () => {
  it('keeps the required values the chosen records miss, as auto reviews of new failures choose them', async () => {
    const supabase = fakeSupabase({ CCY: ['p1', 'p9', 'p8'], MATURITY: ['p7'] });
    const plan = (await planTool().execute({ entityIds: ['p1', 'p2'], groups: ['none'] }, supabase as never)) as { otherGroups: Array<{ key: string; records: number }> };
    expect(plan.otherGroups.map((group) => [group.key, group.records])).toEqual([
      ['RULE:COST_OK:POSITION', 1],
      ['MISSING:CCY:POSITION', 1],
    ]);
    // One read per attribute missing anywhere.
    expect(supabase.calls.filter((call) => call.fn === 'dq_availability_detail').map((call) => call.args.p_attribute_code).sort()).toEqual(['CCY', 'MATURITY']);
  });

  it('leaves missing values out of a plan filtered by rule', async () => {
    const supabase = fakeSupabase({ CCY: ['p1'] });
    const plan = (await planTool().execute({ entityIds: ['p1', 'p2'], ruleCodes: ['COST_OK'], groups: ['none'] }, supabase as never)) as { otherGroups: Array<{ key: string }> };
    expect(plan.otherGroups.map((group) => group.key)).toEqual(['RULE:COST_OK:POSITION']);
    expect(supabase.calls.some((call) => call.fn === 'dq_availability_detail')).toBe(false);
  });

  it('narrows a full pass run to the records it was given, in the pack and in the group members', async () => {
    const pass = { passId: '11111111-1111-4111-8111-111111111111', passRun: 1 };
    const supabase = fakeSupabase({ CCY: ['p1', 'p8', 'p9'] }, { 'MISSING:CCY:POSITION': ['p8'] });
    const plan = (await planTool().execute({ groups: ['MISSING:CCY:POSITION'], ...pass }, supabase as never)) as { groups: Array<{ records: number; inGroup: number; samples: Array<{ id: string }>; onlyNewOrChanged: string }> };
    expect(plan.groups[0]).toMatchObject({ records: 1, inGroup: 3 });
    expect(plan.groups[0].samples.map((row) => row.id)).toEqual(['p8']);
    expect(plan.groups[0].onlyNewOrChanged).toContain('1 of the group\'s 3 records');
    const members = (await tool('get_dq_group_members').execute({ groupKey: 'MISSING:CCY:POSITION', ...pass }, supabase as never)) as { count: number; records: Array<{ id: string }> };
    expect(members.records.map((row) => row.id)).toEqual(['p8']);
    // Nothing recorded for the run, or a database that does not keep it yet: the whole group.
    for (const other of [fakeSupabase({ CCY: ['p1', 'p8', 'p9'] }, {}), fakeSupabase({ CCY: ['p1', 'p8', 'p9'] }, null)]) {
      const whole = (await tool('get_dq_group_members').execute({ groupKey: 'MISSING:CCY:POSITION', ...pass }, other as never)) as { count: number };
      expect(whole.count).toBe(3);
    }
  });
});
