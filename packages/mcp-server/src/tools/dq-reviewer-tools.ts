import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * What the data quality reviewer needs beyond the data quality checks: where an
 * attribute is used, so a gap is weighed by what it breaks, and a way to ask
 * for a rule change. Data quality rules are shared by every client and only a
 * tenant admin changes them, so a client's reviewer files a suggestion, which a
 * tenant admin accepts or declines. See supabase/migrations/20261129140000_dq_reviewer.sql.
 */

const getAttributeUsage: ToolDefinition = {
  name: 'get_attribute_usage',
  description:
    'Where attributes are used, to weigh how much a missing or wrong value matters. For each attribute code (up to 40): the compliance rules that measure, add up, group by or filter on it; the calculated attributes it feeds; the data quality rules that test it; the narratives (reports) that read it; the templates that hold it and whether they require it; the identifiers it is part of; and usedBy, a count of the compliance rules, calculations, narratives and identifiers that depend on it. A value that a compliance test or a report reads matters more than one nothing reads.',
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      attributeCodes: { type: 'array', items: { type: 'string' }, description: 'Attribute codes, such as NAV or MATURITY_DATE.' },
    },
    required: ['attributeCodes'],
  },
  execute: async (args, supabase) => {
    const codes = Array.isArray(args.attributeCodes) ? args.attributeCodes.map(String).filter(Boolean) : [];
    if (codes.length === 0) throw new Error('Name at least one attribute code.');
    const { data, error } = await supabase.rpc('dq_attribute_usage', { p_attribute_codes: codes });
    if (error) throw error;
    return { attributes: data };
  },
};

const suggestDqRuleChange: ToolDefinition = {
  name: 'suggest_dq_rule_change',
  description:
    'File a suggestion to add, change or retire a data quality rule. Rules are shared by every client, so this does not change the rule: it files the suggestion for a tenant admin to accept or decline, and a second suggestion for the same rule refreshes the first. kind is NEW_RULE (needs ruleName, domainCode, ruleExpression; ruleCode must be new), CHANGE_RULE (give only what changes: ruleExpression, severity, ruleType, ruleName, ruleDescription) or RETIRE_RULE. ruleExpression is TRUE for records that FAIL, against lowercase attribute codes; try it with preview_dq_rule first and put what it found in observed. rationale says what you saw in the data that calls for the change; evidence lists the facts, each with where it came from.',
  category: 'dq',
  effect: 'stage',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['NEW_RULE', 'CHANGE_RULE', 'RETIRE_RULE'] },
      ruleCode: { type: 'string', description: 'The rule, or for a new rule a new UPPER_SNAKE code.' },
      ruleName: { type: 'string' },
      domainCode: { type: 'string' },
      attributeCode: { type: 'string' },
      ruleType: { type: 'string', enum: ['COMPLETENESS', 'VALIDITY', 'CONSISTENCY', 'TIMELINESS', 'UNIQUENESS'] },
      severity: { type: 'string', enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] },
      ruleExpression: { type: 'string' },
      ruleDescription: { type: 'string' },
      rationale: { type: 'string' },
      evidence: { type: 'array', items: { type: 'string' } },
      observed: { type: 'object', description: 'What preview_dq_rule found: sampled, wouldFail, examples.' },
      sourceRunId: { type: 'string', description: 'The workflow run this came from, when there is one.' },
    },
    required: ['kind', 'ruleCode', 'rationale'],
  },
  execute: async (args, supabase) => {
    const { data, error } = await supabase.rpc('dq_rule_suggest', {
      p_kind: args.kind,
      p_rule_code: args.ruleCode,
      p_rationale: args.rationale,
      p_rule_name: args.ruleName ?? null,
      p_domain_code: args.domainCode ?? null,
      p_attribute_code: args.attributeCode ?? null,
      p_rule_type: args.ruleType ?? null,
      p_severity: args.severity ?? null,
      p_rule_expression: args.ruleExpression ?? null,
      p_rule_description: args.ruleDescription ?? null,
      p_evidence: Array.isArray(args.evidence) ? args.evidence : [],
      p_observed: args.observed && typeof args.observed === 'object' ? args.observed : {},
      p_source_run_id: typeof args.sourceRunId === 'string' && /^[0-9a-f-]{36}$/i.test(args.sourceRunId) ? args.sourceRunId : null,
    });
    if (error) throw error;
    return { suggestion: data };
  },
};

const listDqRuleSuggestions: ToolDefinition = {
  name: 'list_dq_rule_suggestions',
  description:
    'The data quality rule suggestions filed so far, newest first: each with its kind, the rule, the proposed expression or severity beside the rule as it is now, why, and whether a tenant admin accepted or declined it. status is OPEN (default), ACCEPTED, DECLINED, or ALL. Read it before suggesting, so a suggestion already open or already declined is not filed again.',
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['OPEN', 'ACCEPTED', 'DECLINED', 'ALL'] },
      first: { type: 'number' },
    },
  },
  execute: async (args, supabase) => {
    const status = typeof args.status === 'string' && args.status !== 'ALL' ? args.status : args.status === 'ALL' ? null : 'OPEN';
    const { data, error } = await supabase.rpc('dq_rule_suggestions_list', { p_status: status, p_limit: Math.min(Number(args.first) || 30, 100) });
    if (error) throw error;
    return { suggestions: data };
  },
};

export function registerDqReviewerTools(registry: ToolRegistry): void {
  registry.registerTool(getAttributeUsage);
  registry.registerTool(suggestDqRuleChange);
  registry.registerTool(listDqRuleSuggestions);
}
