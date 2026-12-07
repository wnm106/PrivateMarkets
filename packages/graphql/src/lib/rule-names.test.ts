import { describe, expect, it } from 'vitest';
import { ruleDisplayName } from './rule-names';
import { asProposal } from './workflow-proposal';

describe('what a rule is called', () => {
  it('uses the display name a person knows, never the code', () => {
    expect(ruleDisplayName('POSITION_COST_NONNEGATIVE', 'Cost Basis Not Negative')).toBe('Cost Basis Not Negative');
  });

  it('reads the name out of an older "CODE (Name)" target label', () => {
    expect(ruleDisplayName('POSITION_COST_NONNEGATIVE', 'POSITION_COST_NONNEGATIVE (Cost Basis Not Negative)')).toBe('Cost Basis Not Negative');
  });

  it('takes the proposed name of a new rule, not the "(new)" marker', () => {
    expect(ruleDisplayName('DQR_NAV_JUMP', 'DQR_NAV_JUMP (new)', 'NAV Jump')).toBe('NAV Jump');
    expect(ruleDisplayName('DQR_NAV_JUMP', 'DQR_NAV_JUMP (new)')).toBe('Dqr Nav Jump');
  });

  it('reads a code a person can follow when no name was given', () => {
    expect(ruleDisplayName('DEAL_DATE_NOT_FUTURE')).toBe('Deal Date Not Future');
  });

  it('says something when there is neither a name nor a code', () => {
    expect(ruleDisplayName(null)).toBe('This rule');
  });

  it('rewrites a rule change target to the rule name, and leaves a record target alone', () => {
    const proposal = asProposal({ items: [
      { id: 'c1', tool: 'suggest_dq_rule_change', target: { kind: 'Data quality rule', label: 'POSITION_COST_NONNEGATIVE (Cost Basis Not Negative)' }, args: { ruleCode: 'POSITION_COST_NONNEGATIVE' } },
      { id: 'c2', tool: 'submit_manual_override', target: { kind: 'Position', label: 'POSITION-7' }, args: { entityId: 'p7' } },
    ] });
    expect(proposal.items[0].target.label).toBe('Cost Basis Not Negative');
    expect(proposal.items[1].target.label).toBe('POSITION-7');
  });
});
