import { describe, expect, it } from 'vitest';
import { autoReviewTrigger, hasReviewerAgent, mapSuggestion, reviewerRun, reviewerWorkflow } from './dq-reviewer';
import { DQ_REVIEWER_AGENT, WORKFLOW_TEMPLATES } from './workflow-templates';
import { isReadTool, validateGraph } from './workflow-graph';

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
});
