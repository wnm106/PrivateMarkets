import { describe, expect, it } from 'vitest';
import { autoReviewTrigger, coveringRun, hasReviewerAgent, mapSuggestion, openSuggestions, reviewerRun, reviewerWorkflow } from './dq-reviewer';
import { DQ_REVIEWER_AGENT, WORKFLOW_TEMPLATES } from './workflow-templates';
import { isReadTool, validateGraph } from './workflow-graph';
import { SHARED_ID_PROBLEM } from './workflow-proposal';

describe('the data quality reviewer', () => {
  it('reads what a run covered, found and proposed', () => {
    const run = reviewerRun({
      id: 'r1', status: 'WAITING', created_at: '2026-11-29T10:00:00Z', input: { focus: 'Missing NAV dates', filters: { entityIds: ['a', 'b', 'c'] } },
      steps: [{ node_id: 'review_data', output: { summary: 'Looked at 3 funds.', proposal: { items: [
        { tool: 'submit_manual_override', confidence: 'HIGH' },
        { tool: 'submit_manual_override', confidence: 'HIGH', needsReview: true },
        { tool: 'suggest_dq_rule_change', confidence: 'MEDIUM' },
      ] } } }],
      reviews: [{ status: 'OPEN' }],
    });
    expect(run).toMatchObject({ focus: 'Missing NAV dates', recordCount: 3, summary: 'Looked at 3 funds.', remediations: 2, ruleSuggestions: 1, confident: 1, waitingForReview: true, approvedByGrant: false });
    expect(reviewerRun({ id: 'r2', status: 'QUEUED', input: {}, reviews: [{ status: 'APPROVED', decision: { autonomy: { grantId: 'g' } } }] })).toMatchObject({ recordCount: null, summary: null, remediations: 0, approvedByGrant: true });
  });

  it('maps a suggestion beside the rule as it is today', () => {
    const s = mapSuggestion({ id: 's', kind: 'CHANGE_RULE', ruleCode: 'NAV_POSITIVE', severity: 'HIGH', rationale: 'NAV feeds the leverage test', evidence: ['x', 2], observed: { sampled: 25, wouldFail: 3 }, status: 'OPEN', updatedAt: 't', current: { severity: 'LOW', active: true }, canDecide: true });
    expect(s).toMatchObject({ kind: 'CHANGE_RULE', severity: 'HIGH', evidence: ['x', '2'], sampled: 25, wouldFail: 3, current: { severity: 'LOW', active: true }, canDecide: true });
    expect(mapSuggestion({ id: 's', kind: 'CHANGE_RULE', ruleCode: 'NAV_POSITIVE', rationale: 'r', status: 'OPEN', updatedAt: 't', current: { ruleName: 'NAV Is Positive', severity: 'LOW', active: true } }).ruleName).toBe('NAV Is Positive');
    expect(mapSuggestion({ id: 's', kind: 'odd', rationale: 'r' }).kind).toBe('NEW_RULE');
  });

  it('finds the client’s own workflow, its agent, and its auto-review trigger', () => {
    const rows = [{ id: 'shared', workflow_code: 'DQ_REVIEW', client_id: null }, { id: 'mine', workflow_code: 'DQ_REVIEW', client_id: 'c1' }];
    expect(reviewerWorkflow(rows, 'c1')?.id).toBe('mine');
    expect(reviewerWorkflow(rows, 'c2')).toBeNull();
    expect(hasReviewerAgent([{ agent_code: 'DQ_REVIEWER', client_id: null }], 'c1')).toBe(true);
    expect(hasReviewerAgent([{ agent_code: 'DQ_REVIEWER', client_id: 'c2' }], 'c1')).toBe(false);
    expect(autoReviewTrigger([{ source: 'FEED' }, { id: 't', source: 'DQ_FAILURES' }])?.id).toBe('t');
  });

  it('is a sound workflow whose agent may read what the step reads and propose only remediations and suggestions', () => {
    const template = WORKFLOW_TEMPLATES.find((candidate) => candidate.code === 'DQ_REVIEW')!;
    expect(validateGraph(template.graph).filter((problem) => (problem as { level?: string }).level !== 'warning')).toEqual([]);
    const step = template.graph.nodes.find((node) => node.type === 'agent')!;
    const tools = step.config.tools as string[];
    expect(tools.every(isReadTool)).toBe(true);
    expect(tools.every((tool) => DQ_REVIEWER_AGENT.toolNames.includes(tool))).toBe(true);
    for (const tool of step.config.proposable as string[]) expect(DQ_REVIEWER_AGENT.toolNames).toContain(tool);
    expect(step.config.proposable).not.toContain('create_dq_rule');
  });

  it('lists what a run proposed, with the record and value behind each fix', () => {
    const run = reviewerRun({ id: 'r', status: 'WAITING', input: {}, reviews: [], steps: [{ node_id: 'review_data', output: { proposal: { items: [
      { tool: 'submit_manual_override', summary: 'Set NAV', confidence: 'high', target: { label: 'FUND-7', entityId: 'e7' }, args: { entityId: 'e7', attributeCode: 'NAV', value: 412.6 } },
      { tool: 'save_dq_rule', summary: 'Tighten NAV', confidence: 'MEDIUM', target: { label: 'OUR_NAV' }, args: { ruleCode: 'OUR_NAV' } },
    ] } } }] });
    expect(run.items[0]).toMatchObject({ kind: 'FIX', confidence: 'HIGH', entityId: 'e7', attributeCode: 'NAV', value: '412.6' });
    expect(run.items[1]).toMatchObject({ kind: 'RULE', entityId: null, value: null });
    expect(run.remediations).toBe(1);
  });

  it('names a rule change by the rule name, not its code', () => {
    const run = reviewerRun({
      id: 'r', status: 'WAITING', input: {}, reviews: [],
      steps: [{ node_id: 'review_data', output: { proposal: { items: [
        { tool: 'suggest_dq_rule_change', summary: 'Loosen cost', target: { label: 'POSITION_COST_NONNEGATIVE (Cost Basis Not Negative)' }, args: { kind: 'CHANGE_RULE', ruleCode: 'POSITION_COST_NONNEGATIVE' } },
      ] } } }],
    }, new Map([['POSITION_COST_NONNEGATIVE', 'Cost Basis Not Negative']]));
    expect(run.items[0].target).toBe('Cost Basis Not Negative');
  });

  it('finds an open review that already covers the records, and ignores finished ones', () => {
    const open = reviewerRun({ id: 'open', status: 'WAITING', input: { filters: { entityIds: ['a', 'b', 'c'] } }, reviews: [{ status: 'OPEN' }] });
    const done = reviewerRun({ id: 'done', status: 'SUCCEEDED', input: { filters: { entityIds: ['x'] } }, reviews: [] });
    const typeOnly = reviewerRun({ id: 'type', status: 'RUNNING', input: { filters: { domainCode: 'FUND', limit: 25 } }, reviews: [] });
    const inputs = new Map<string, Record<string, any>>([
      ['open', { filters: { entityIds: ['a', 'b', 'c'] } }], ['done', { filters: { entityIds: ['x'] } }], ['type', { filters: { domainCode: 'FUND', limit: 25 } }],
    ]);
    expect(coveringRun([open, done, typeOnly], { entityIds: ['a', 'c'] }, inputs)?.id).toBe('open');
    expect(coveringRun([open, done, typeOnly], { entityIds: ['a', 'z'] }, inputs)).toBeNull();
    expect(coveringRun([open, done, typeOnly], { entityIds: ['x'] }, inputs)).toBeNull();
    expect(coveringRun([open, done, typeOnly], { domainCode: 'FUND' }, inputs)?.id).toBe('type');
    expect(coveringRun([open, done, typeOnly], { domainCode: 'LOAN' }, inputs)).toBeNull();
  });
});

describe('open reviewer suggestions', () => {
  it('lists every change of an open review with its saved choice, keyed to its record or rule', () => {
    const { reviews, items } = openSuggestions([
      {
        id: 'run1',
        reviews: [
          {
            id: 'rev1', status: 'OPEN', can_review: false, blocker: 'You started this run, so someone else has to review it.', created_at: 't',
            draft: { c1: { decision: 'APPROVE' } },
            proposal: { items: [
              { id: 'c1', tool: 'submit_manual_override', confidence: 'MEDIUM', summary: 'Set Currency to USD', rationale: 'SOFR', evidence: ['e'], target: { label: 'Pos 1', domainCode: 'POSITION', entityId: 'p1' }, args: { entityId: 'p1', attributeCode: 'POSITION_CURRENCY', value: 'USD' } },
              { id: 'c2', tool: 'suggest_dq_rule_change', confidence: 'HIGH', args: { kind: 'CHANGE_RULE', ruleCode: 'R1', ruleName: 'Rule 1', evidence: ['x'], observed: { sampled: 852, wouldFail: 1 } } },
            ] },
          },
          { id: 'old', status: 'APPROVED', proposal: { items: [{ id: 'c9', tool: 'submit_manual_override' }] } },
        ],
      },
    ]);
    expect(reviews).toEqual([{ id: 'rev1', runId: 'run1', createdAt: 't', canReview: false, blocker: 'You started this run, so someone else has to review it.', total: 2, approved: 1, rejected: 0 }]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ itemId: 'c1', kind: 'FIX', entityId: 'p1', entityName: 'Pos 1', attributeCode: 'POSITION_CURRENCY', value: 'USD', choice: 'APPROVE', evidence: ['e'] });
    expect(items[1]).toMatchObject({ itemId: 'c2', kind: 'RULE', entityId: null, value: null, ruleCode: 'R1', ruleKind: 'CHANGE_RULE', sampled: 852, wouldFail: 1, choice: null, evidence: ['x'] });
  });

  it('takes no choices on a review whose changes share an id, and lists each one apart', () => {
    const change = (entityId: string) => ({ id: 'c1', tool: 'submit_manual_override', args: { entityId } });
    const { reviews, items } = openSuggestions([
      { id: 'run1', reviews: [{ id: 'rev1', status: 'OPEN', can_review: true, draft: { c1: { decision: 'APPROVE' } }, proposal: { items: [change('p1'), change('p2')] } }] },
    ]);
    expect(reviews[0]).toMatchObject({ canReview: false, blocker: SHARED_ID_PROBLEM, total: 2, approved: 2 });
    expect(items.map((item) => [item.itemId, item.entityId, item.choice])).toEqual([['c1', 'p1', 'APPROVE'], ['c1#2', 'p2', 'APPROVE']]);
  });

  it('names a rule change by the rule name, never its code', () => {
    const { items } = openSuggestions([
      { id: 'run1', reviews: [{ id: 'rev1', status: 'OPEN', proposal: { items: [
        { id: 'c1', tool: 'suggest_dq_rule_change', args: { kind: 'CHANGE_RULE', ruleCode: 'POSITION_COST_NONNEGATIVE' } },
      ] } }] },
    ], new Map([['POSITION_COST_NONNEGATIVE', 'Cost Basis Not Negative']]));
    expect(items[0]).toMatchObject({ ruleCode: 'POSITION_COST_NONNEGATIVE', ruleName: 'Cost Basis Not Negative' });
  });
});
