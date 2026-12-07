import { selectedIds } from '@tapestrai/graphql/src/lib/workflow-filters';
import { ComplianceEngine } from '@tapestrai/graphql/src/lib/compliance-engine';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

// `compliance` lives in a non-public Postgres schema; every call must go
// through `.schema('compliance')` first.
function cx(supabase: any) {
  return supabase.schema('compliance');
}

const listComplianceRules: ToolDefinition = {
  name: 'list_compliance_rules',
  description: 'Compliance rules and their codes. Call this before get, evaluate, or update. Use the returned ruleCode. Do not invent one. anchorDomainCode, when used as a filter, comes from list_domain_types.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCategory: { type: 'string', enum: ['CONCENTRATION', 'EXPOSURE', 'DIVERSIFICATION', 'ELIGIBILITY', 'LEVERAGE', 'LIQUIDITY', 'FORTY_ACT', 'COVERAGE', 'COLLATERAL_QUALITY', 'OTHER'], description: 'Filter by rule category' },
      anchorDomainCode: { type: 'string', description: 'Filter by the entity level the rule is assigned to (e.g. FUND, ISSUER)' },
      isActive: { type: 'boolean', description: 'Filter by active status' },
    },
  },
  execute: async (args, supabase) => {
    let query = cx(supabase).from('rules').select('*').order('created_at', { ascending: false });
    if (args.ruleCategory) query = query.eq('rule_category', args.ruleCategory);
    if (args.anchorDomainCode) query = query.eq('anchor_domain_code', args.anchorDomainCode);
    if (args.isActive !== undefined) query = query.eq('is_active', args.isActive);

    const { data, error } = await query;
    if (error) throw error;

    return {
      rules: (data || []).map((row: any) => ({
        id: row.id,
        ruleCode: row.rule_code,
        ruleName: row.rule_name,
        ruleCategory: row.rule_category,
        anchorDomainCode: row.anchor_domain_code,
        appliesToAll: row.applies_to_all,
        isActive: row.is_active,
        description: row.description,
      })),
    };
  },
};

const getComplianceRuleVersion: ToolDefinition = {
  name: 'get_compliance_rule_version',
  description: 'Which version of a rule is in force on an as-of date and knowledge date. ruleCode comes from list_compliance_rules. asOfDate is YYYY-MM-DD. Use this before describing historical rule behavior.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'The rule_code to resolve' },
      asOfDate: { type: 'string', description: 'Valid-time date (YYYY-MM-DD), e.g. the business date being evaluated' },
      knowledgeDate: { type: 'string', description: 'System/knowledge time (ISO timestamp). Defaults to now. Use a past timestamp to see what the rule looked like back then.' },
    },
    required: ['ruleCode', 'asOfDate'],
  },
  execute: async (args, supabase) => {
    const { data: rule, error: ruleError } = await cx(supabase).from('rules').select('id').eq('rule_code', args.ruleCode).single();
    if (ruleError) throw ruleError;

    const { data, error } = await cx(supabase).rpc('resolve_rule_version', {
      p_rule_id: rule.id,
      p_as_of_date: args.asOfDate,
      p_knowledge_date: args.knowledgeDate || new Date().toISOString(),
    });
    if (error) throw error;

    return { version: data };
  },
};

const evaluateComplianceRule: ToolDefinition = {
  name: 'evaluate_compliance_rule',
  effect: 'stage',
  description: 'Run a compliance rule and return result and breach counts. ruleCode comes from list_compliance_rules. asOfDate is YYYY-MM-DD, and today when left out. sourceScope is the golden record or one source code from the source registry. Read get_compliance_rule first if you need to explain the rule. For an ad hoc count that is not a saved rule, use query_data.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'The rule_code to evaluate' },
      asOfDate: { type: 'string', description: 'Valid-time date (YYYY-MM-DD) to evaluate' },
      knowledgeDate: { type: 'string', description: 'System/knowledge time (ISO timestamp). Defaults to now.' },
      sourceScope: { type: 'string', description: "'GOLDEN' (default) or a specific source_code (e.g. 'BLOOMBERG') for single-source evaluation" },
    },
    required: ['ruleCode'],
  },
  execute: async (args, supabase) => {
    const { data: runId, error } = await cx(supabase).rpc('evaluate_rule', {
      p_rule_code: args.ruleCode,
      // A run started with no date scores the rule as of today.
      p_as_of_date: args.asOfDate || new Date().toISOString().slice(0, 10),
      p_knowledge_date: args.knowledgeDate || new Date().toISOString(),
      p_source_scope: args.sourceScope || null,
      p_triggered_by: null,
    });
    if (error) throw error;

    const { data: run, error: runError } = await cx(supabase).from('rule_evaluation_runs').select('*').eq('id', runId).single();
    if (runError) throw runError;

    return {
      runId: run.id,
      runStatus: run.run_status,
      asOfDate: run.as_of_date,
      knowledgeDate: run.knowledge_date,
      sourceScope: run.source_scope,
      resultCount: run.result_count,
      breachCount: run.breach_count,
      errorMessage: run.error_message,
    };
  },
};

const listComplianceBreaches: ToolDefinition = {
  name: 'list_compliance_breaches',
  description: 'SOFT_BREACH and HARD_BREACH rows from an evaluation. ruleCode comes from list_compliance_rules. runId comes from evaluate_compliance_rule. Do not treat a missing run as zero breaches.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleId: { type: 'string', description: 'Filter by rule id' },
      runId: { type: 'string', description: 'Filter by a specific evaluation run id' },
      status: { type: 'string', enum: ['SOFT_BREACH', 'HARD_BREACH'], description: 'Filter by breach severity; omit to return both' },
      entityIds: { type: 'array', items: { type: 'string' }, description: 'Only breaches on these records. Leave out for every record. An empty list returns nothing.' },
      first: { type: 'number', description: 'Max number of results to return', default: 50 },
    },
  },
  execute: async (args, supabase) => {
    const ids = selectedIds(args.entityIds);
    if (ids && ids.length === 0) return { breaches: [] };
    let query = cx(supabase).from('rule_evaluation_results').select('*').order('evaluated_at', { ascending: false });
    if (ids) query = query.in('anchor_entity_id', ids);

    if (args.ruleId) query = query.eq('rule_id', args.ruleId);
    if (args.runId) query = query.eq('run_id', args.runId);
    if (args.status) {
      query = query.eq('status', args.status);
    } else {
      query = query.in('status', ['SOFT_BREACH', 'HARD_BREACH']);
    }
    query = query.limit(args.first || 50);

    const { data, error } = await query;
    if (error) throw error;

    return {
      breaches: (data || []).map((row: any) => ({
        id: row.id,
        runId: row.run_id,
        ruleId: row.rule_id,
        anchorEntityId: row.anchor_entity_id,
        groupByValue: row.group_by_value,
        asOfDate: row.as_of_date,
        numeratorValue: row.numerator_value,
        denominatorValue: row.denominator_value,
        computedValue: row.computed_value,
        limitDirection: row.limit_direction,
        softLimitValue: row.soft_limit_value,
        hardLimitValue: row.hard_limit_value,
        status: row.status,
        breachAmount: row.breach_amount,
        contributingCount: row.contributing_count,
      })),
    };
  },
};

// ────────────────────────────────────────────────────────────────────────────
// Write tools – allow agents to create and manage compliance rules
// ────────────────────────────────────────────────────────────────────────────

const getComplianceRule: ToolDefinition = {
  name: 'get_compliance_rule',
  description: 'One rule, including versions, conditions, and scope. ruleCode comes from list_compliance_rules. Read this before changing the rule.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'The rule_code to look up' },
      id: { type: 'string', description: 'The rule UUID (alternative to ruleCode)' },
    },
  },
  execute: async (args, supabase) => {
    let query = cx(supabase).from('rules').select('*');
    if (args.id) query = query.eq('id', args.id);
    else if (args.ruleCode) query = query.eq('rule_code', args.ruleCode);
    else throw new Error('Must provide id or ruleCode');

    const { data: rule, error: ruleError } = await query.maybeSingle();
    if (ruleError) throw ruleError;
    if (!rule) return { rule: null };

    const { data: versions } = await cx(supabase)
      .from('rule_versions')
      .select('*, conditions:rule_conditions(*)')
      .eq('rule_id', rule.id)
      .order('version_number', { ascending: false });

    const { data: scopeAssignments } = await cx(supabase)
      .from('scope_assignments')
      .select('*')
      .eq('rule_id', rule.id);

    return {
      rule: {
        id: rule.id, ruleCode: rule.rule_code, ruleName: rule.rule_name,
        ruleCategory: rule.rule_category, anchorDomainCode: rule.anchor_domain_code,
        appliesToAll: rule.applies_to_all, isActive: rule.is_active,
        description: rule.description, metadata: rule.metadata,
        createdAt: rule.created_at, createdBy: rule.created_by,
        versions: (versions || []).map((v: any) => mapVersionRow(v)),
        scopeAssignments: (scopeAssignments || []).map((s: any) => ({
          id: s.id, scopeType: s.scope_type, entityId: s.entity_id,
          includeChildren: s.include_children, notes: s.notes,
          createdAt: s.created_at, createdBy: s.created_by,
        })),
      },
    };
  },
};

function mapVersionRow(v: any) {
  return {
    id: v.id, versionNumber: v.version_number,
    validFrom: v.valid_from, validTo: v.valid_to,
    systemFrom: v.system_from, systemTo: v.system_to,
    changeReason: v.change_reason,
    baseDomainCode: v.base_domain_code,
    baseRollupPath: v.base_rollup_path, groupByPath: v.group_by_path,
    groupByAttributeCode: v.group_by_attribute_code,
    numeratorAttributeCode: v.numerator_attribute_code,
    numeratorAggregation: v.numerator_aggregation,
    numeratorDimension: v.numerator_dimension,
    denominatorAttributeCode: v.denominator_attribute_code,
    denominatorAggregation: v.denominator_aggregation,
    denominatorDimension: v.denominator_dimension,
    denominatorScope: v.denominator_scope,
    denominatorSource: v.denominator_source || 'BASE',
    denominatorConstantValue: v.denominator_constant_value,
    groupByDimension: v.group_by_dimension,
    resultTransform: v.result_transform, resultUnit: v.result_unit,
    limitDirection: v.limit_direction,
    softLimitValue: v.soft_limit_value, hardLimitValue: v.hard_limit_value,
    hardLimitAttributeCode: v.hard_limit_attribute_code, softLimitFactor: v.soft_limit_factor,
    defaultSourceScope: v.default_source_scope, isActive: v.is_active,
    conditions: (v.conditions || []).map((c: any) => ({
      id: c.id, appliesTo: c.applies_to, conditionGroup: c.condition_group,
      conditionOrder: c.condition_order, attributeCode: c.attribute_code,
      attributeDimension: c.attribute_dimension, operator: c.operator,
      value: c.value, compareAttributeCode: c.compare_attribute_code,
      compareDimension: c.compare_dimension, logicOperator: c.logic_operator,
    })),
    metadata: v.metadata, createdAt: v.created_at, createdBy: v.created_by,
  };
}

const createComplianceRule: ToolDefinition = {
  name: 'create_compliance_rule',
  description: 'Create the identity of a compliance rule. Call list_compliance_rules first so you do not duplicate a ruleCode. anchorDomainCode comes from list_domain_types. This does not define the math. Call create_compliance_rule_version next, then create_compliance_scope_assignment when the rule does not apply to every record.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'Unique code for the rule (e.g. "FUND_CONC_5PCT")' },
      ruleName: { type: 'string', description: 'Human-readable name (e.g. "Fund Concentration 5% Limit")' },
      ruleCategory: { type: 'string', enum: ['CONCENTRATION', 'EXPOSURE', 'DIVERSIFICATION', 'ELIGIBILITY', 'LEVERAGE', 'LIQUIDITY', 'FORTY_ACT', 'COVERAGE', 'COLLATERAL_QUALITY', 'OTHER'], description: 'Category of the rule' },
      anchorDomainCode: { type: 'string', description: 'The domain code this rule anchors to (e.g. "FUND", "ISSUER"). Must be a valid domain_type.' },
      appliesToAll: { type: 'boolean', description: 'If true, applies to all entities of anchor domain by default. If false, only explicitly assigned entities. Default: true.' },
      isActive: { type: 'boolean', description: 'Whether the rule is active. Default: true.' },
      description: { type: 'string', description: 'Description of the rule purpose' },
      metadata: { type: 'object', description: 'Optional JSON metadata' },
    },
    required: ['ruleCode', 'ruleName', 'ruleCategory', 'anchorDomainCode'],
  },
  execute: async (args, supabase) => {
    const { data, error } = await cx(supabase)
      .from('rules')
      .insert({
        rule_code: args.ruleCode,
        rule_name: args.ruleName,
        rule_category: args.ruleCategory,
        anchor_domain_code: args.anchorDomainCode,
        applies_to_all: args.appliesToAll !== undefined ? args.appliesToAll : true,
        is_active: args.isActive !== undefined ? args.isActive : true,
        description: args.description || null,
        metadata: args.metadata || null,
      })
      .select()
      .single();
    if (error) throw error;

    return {
      rule: {
        id: data.id, ruleCode: data.rule_code, ruleName: data.rule_name,
        ruleCategory: data.rule_category, anchorDomainCode: data.anchor_domain_code,
        appliesToAll: data.applies_to_all, isActive: data.is_active,
        description: data.description, createdAt: data.created_at,
      },
    };
  },
};

const updateComplianceRule: ToolDefinition = {
  name: 'update_compliance_rule',
  description: 'Change a rule name, category, description, or active flag. ruleCode comes from list_compliance_rules. This does not change the math. Call create_compliance_rule_version for that.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The rule UUID to update' },
      ruleCode: { type: 'string', description: 'The rule_code to look up (alternative to id)' },
      ruleName: { type: 'string', description: 'New rule name' },
      ruleCategory: { type: 'string', enum: ['CONCENTRATION', 'EXPOSURE', 'DIVERSIFICATION', 'ELIGIBILITY', 'LEVERAGE', 'LIQUIDITY', 'FORTY_ACT', 'COVERAGE', 'COLLATERAL_QUALITY', 'OTHER'] },
      appliesToAll: { type: 'boolean' },
      isActive: { type: 'boolean' },
      description: { type: 'string' },
    },
  },
  execute: async (args, supabase) => {
    let ruleId = args.id;
    if (!ruleId && args.ruleCode) {
      const { data: rule, error: lookupError } = await cx(supabase)
        .from('rules').select('id').eq('rule_code', args.ruleCode).single();
      if (lookupError) throw lookupError;
      ruleId = rule.id;
    }
    if (!ruleId) throw new Error('Must provide id or ruleCode');

    const updatePayload: Record<string, any> = {};
    if (args.ruleName !== undefined) updatePayload.rule_name = args.ruleName;
    if (args.ruleCategory !== undefined) updatePayload.rule_category = args.ruleCategory;
    if (args.appliesToAll !== undefined) updatePayload.applies_to_all = args.appliesToAll;
    if (args.isActive !== undefined) updatePayload.is_active = args.isActive;
    if (args.description !== undefined) updatePayload.description = args.description;

    if (Object.keys(updatePayload).length === 0) return { message: 'No fields to update' };

    const { data, error } = await cx(supabase)
      .from('rules').update(updatePayload).eq('id', ruleId).select().single();
    if (error) throw error;

    return {
      rule: {
        id: data.id, ruleCode: data.rule_code, ruleName: data.rule_name,
        ruleCategory: data.rule_category, anchorDomainCode: data.anchor_domain_code,
        appliesToAll: data.applies_to_all, isActive: data.is_active,
        description: data.description,
      },
    };
  },
};

const deleteComplianceRule: ToolDefinition = {
  name: 'delete_compliance_rule',
  description: 'Delete a rule and its versions, conditions, scope, and evaluation history. ruleCode comes from list_compliance_rules. To keep the history and stop the rule, call update_compliance_rule with isActive false.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The rule UUID to delete' },
      ruleCode: { type: 'string', description: 'The rule_code to look up (alternative to id)' },
    },
  },
  execute: async (args, supabase) => {
    let ruleId = args.id;
    if (!ruleId && args.ruleCode) {
      const { data: rule, error: lookupError } = await cx(supabase)
        .from('rules').select('id').eq('rule_code', args.ruleCode).single();
      if (lookupError) throw lookupError;
      ruleId = rule.id;
    }
    if (!ruleId) throw new Error('Must provide id or ruleCode');

    // Delete in dependency order
    const { data: runs } = await cx(supabase)
      .from('rule_evaluation_runs').select('id').eq('rule_id', ruleId);
    if (runs && runs.length > 0) {
      const runIds = runs.map((r: any) => r.id);
      await cx(supabase).from('rule_evaluation_results').delete().in('run_id', runIds);
    }
    await cx(supabase).from('rule_evaluation_runs').delete().eq('rule_id', ruleId);

    const { data: versions } = await cx(supabase)
      .from('rule_versions').select('id').eq('rule_id', ruleId);
    if (versions && versions.length > 0) {
      const versionIds = versions.map((v: any) => v.id);
      await cx(supabase).from('rule_conditions').delete().in('rule_version_id', versionIds);
    }
    await cx(supabase).from('rule_versions').delete().eq('rule_id', ruleId);

    await cx(supabase).from('scope_assignments').delete().eq('rule_id', ruleId);

    const { error } = await cx(supabase).from('rules').delete().eq('id', ruleId);
    if (error) throw error;

    return { success: true, deletedRuleId: ruleId };
  },
};

const createComplianceRuleVersion: ToolDefinition = {
  name: 'create_compliance_rule_version',
  description: 'Add the math of a compliance rule: rollup, numerator, denominator, limits, and conditions. ruleCode comes from list_compliance_rules or create_compliance_rule. Attribute codes come from get_template_metadata. Relationship codes come from get_relationship_types. Read the tapestrai://model/compliance-guide resource before choosing the rollup. Do not invent codes. The version becomes current from validFrom.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleId: { type: 'string', description: 'The rule UUID to create a version for' },
      ruleCode: { type: 'string', description: 'The rule_code (alternative to ruleId)' },
      changeReason: { type: 'string', description: 'Why this version was created' },
      validFrom: { type: 'string', description: 'Valid-time start date (YYYY-MM-DD). Defaults to today.' },
      validTo: { type: 'string', description: 'Valid-time end date (YYYY-MM-DD). NULL = open-ended.' },
      baseDomainCode: { type: 'string', description: 'Domain code of base entities to aggregate' },
      baseRollupPath: { type: 'array', items: { type: 'object', properties: { relationshipCode: { type: 'string' }, direction: { type: 'string', enum: ['UP', 'DOWN'] }, recursive: { type: 'boolean', description: 'Follow the relationship any number of times' }, maxHops: { type: 'number', description: 'More than 1 is stored as recursive' }, includeEndpoints: { type: 'boolean' } } }, description: 'Hops from anchor to base. Empty = single-record.' },
      groupByPath: { type: 'array', items: { type: 'object', properties: { relationshipCode: { type: 'string' }, direction: { type: 'string', enum: ['UP', 'DOWN'] }, recursive: { type: 'boolean', description: 'Follow the relationship any number of times' }, maxHops: { type: 'number', description: 'More than 1 is stored as recursive' }, includeEndpoints: { type: 'boolean' } } }, description: 'Hops from base to group-by entity.' },
      groupByAttributeCode: { type: 'string', description: 'Attribute to group by (e.g. "MOODYS_INDUSTRY_CODE", the issuer\'s registered industry)' },
      numeratorAttributeCode: { type: 'string', description: 'Attribute for numerator (e.g. "MARKET_VALUE")' },
      numeratorAggregation: { type: 'string', enum: ['SUM', 'COUNT', 'AVG', 'MAX', 'MIN', 'VALUE'] },
      numeratorDimension: { type: 'object', description: 'Optional bi-temporal dimension override' },
      denominatorAttributeCode: { type: 'string', description: 'Attribute for denominator (omit if using constant)' },
      denominatorAggregation: { type: 'string', enum: ['SUM', 'COUNT', 'AVG', 'MAX', 'MIN'] },
      denominatorDimension: { type: 'object' },
      denominatorScope: { type: 'string', enum: ['SAME_GROUP', 'ANCHOR_TOTAL', 'CONSTANT'], description: 'Default: SAME_GROUP. ANCHOR_TOTAL is the whole fund. Omit the denominator attribute for a count or a total.' },
      denominatorSource: { type: 'string', enum: ['BASE', 'ANCHOR'], description: 'BASE aggregates positions. ANCHOR reads the denominator attribute on the fund, for example NAV. Default: BASE.' },
      denominatorConstantValue: { type: 'number', description: 'Fixed denominator value' },
      groupByDimension: { type: 'object' },
      resultTransform: { type: 'string', enum: ['NONE', 'DIFFERENCE', 'ABS_DIFFERENCE', 'PCT_CHANGE', 'ABS_PCT_CHANGE'], description: 'Default: NONE' },
      resultUnit: { type: 'string', enum: ['PERCENTAGE', 'RATIO', 'CURRENCY', 'COUNT'] },
      limitDirection: { type: 'string', enum: ['MAX', 'MIN'], description: 'Legacy only. A fund sets each limit as a maximum (breach above) or a minimum (breach below). Omit this on the rule.' },
      hardLimitAttributeCode: { type: 'string', description: 'Preview only: attribute on the anchor the rule builder test run reads as the hard limit. Scoring uses only targets set on each record.' },
      softLimitFactor: { type: 'number', description: 'Preview only: warning as a fraction of that preview limit, from 0 to 1.' },
      softLimitValue: { type: 'number', description: 'Preview only: warning level for the rule builder test run. Scoring uses only targets set on each record.' },
      hardLimitValue: { type: 'number', description: 'Preview only: limit for the rule builder test run. Scoring uses only targets set on each record.' },
      defaultSourceScope: { type: 'string', description: '"GOLDEN" or source_code. Default: GOLDEN' },
      conditions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            appliesTo: { type: 'string', enum: ['ANCHOR', 'BASE'] },
            conditionGroup: { type: 'number', description: 'Same group=ANDed, different groups=ORed' },
            conditionOrder: { type: 'number' },
            attributeCode: { type: 'string' },
            attributeDimension: { type: 'object' },
            operator: { type: 'string', enum: ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'is_null', 'is_not_null'] },
            value: { description: 'Value to compare against' },
            compareAttributeCode: { type: 'string', description: 'Compare vs another attribute' },
            compareDimension: { type: 'object' },
            logicOperator: { type: 'string', enum: ['AND', 'OR'], description: 'Default: AND' },
          },
          required: ['appliesTo', 'conditionGroup', 'attributeCode', 'operator'],
        },
        description: 'Eligibility conditions filtering entities',
      },
    },
    required: ['baseDomainCode', 'numeratorAttributeCode', 'numeratorAggregation'],
  },
  execute: async (args, supabase) => {
    let ruleId = args.ruleId;
    if (!ruleId && args.ruleCode) {
      const { data: rule, error: lookupError } = await cx(supabase)
        .from('rules').select('id').eq('rule_code', args.ruleCode).single();
      if (lookupError) throw lookupError;
      ruleId = rule.id;
    }
    if (!ruleId) throw new Error('Must provide ruleId or ruleCode');

    // Hops in the form the rule engine reads: relationship_code, direction, recursive.
    const hops = (path: unknown) => (Array.isArray(path) ? path : []).map((hop: any) => ({
      relationship_code: hop?.relationshipCode ?? hop?.relationship_code,
      direction: hop?.direction === 'DOWN' ? 'DOWN' : 'UP',
      recursive: hop?.recursive === true || Number(hop?.maxHops) > 1,
    }));

    // Columns that are NOT NULL take their defaults when the caller leaves them out.
    const versionPayload: Record<string, any> = {
      change_reason: args.changeReason || null,
      valid_from: args.validFrom || new Date().toISOString().slice(0, 10),
      valid_to: args.validTo || '9999-12-31',
      base_domain_code: args.baseDomainCode,
      base_rollup_path: hops(args.baseRollupPath),
      group_by_path: hops(args.groupByPath),
      group_by_attribute_code: args.groupByAttributeCode || null,
      numerator_attribute_code: args.numeratorAttributeCode,
      numerator_aggregation: args.numeratorAggregation,
      numerator_dimension: args.numeratorDimension || {},
      denominator_attribute_code: args.denominatorAttributeCode || null,
      denominator_aggregation: args.denominatorAggregation || null,
      denominator_dimension: args.denominatorDimension || {},
      denominator_scope: args.denominatorScope || 'SAME_GROUP',
      denominator_source: args.denominatorSource || 'BASE',
      denominator_constant_value: args.denominatorConstantValue ?? null,
      group_by_dimension: args.groupByDimension || {},
      result_transform: args.resultTransform || 'NONE',
      result_unit: args.resultUnit || 'PERCENTAGE',
      hard_limit_attribute_code: args.hardLimitAttributeCode || null,
      soft_limit_factor: args.softLimitFactor ?? null,
      limit_direction: args.limitDirection || null,
      soft_limit_value: args.softLimitValue ?? null,
      hard_limit_value: args.hardLimitValue ?? null,
      default_source_scope: args.defaultSourceScope || 'GOLDEN',
      is_active: true,
    };
    const conditionRows = (args.conditions || []).map((c: any, index: number) => ({
      applies_to: c.appliesTo,
      condition_group: c.conditionGroup, condition_order: c.conditionOrder ?? index + 1,
      attribute_code: c.attributeCode, attribute_dimension: c.attributeDimension || {},
      operator: c.operator,
      value: c.value !== undefined ? (typeof c.value === 'object' ? JSON.stringify(c.value) : c.value) : null,
      compare_attribute_code: c.compareAttributeCode || null,
      compare_dimension: c.compareDimension || {},
      logic_operator: c.logicOperator || 'AND',
    }));

    // One transaction takes the next version number and saves the version with its
    // conditions, or saves nothing. The live version stays in effect until validFrom.
    const { data: versionId, error: saveError } = await cx(supabase).rpc('create_rule_version', {
      p_rule_id: ruleId,
      p_version: versionPayload,
      p_conditions: conditionRows,
      p_measure_lines: [],
    });
    if (saveError) throw saveError;
    if (!versionId) throw new Error('The rule version was not saved.');

    const { data: version, error: versionError } = await cx(supabase)
      .from('rule_versions').select('*').eq('id', versionId).single();
    if (versionError) throw versionError;
    const { data: conditions, error: condError } = await cx(supabase)
      .from('rule_conditions').select('*').eq('rule_version_id', versionId).is('measure_line_id', null)
      .order('condition_group').order('condition_order');
    if (condError) throw condError;
    const createdConditions: any[] = conditions || [];

    return {
      version: {
        id: version.id, ruleId: version.rule_id, versionNumber: version.version_number,
        validFrom: version.valid_from, validTo: version.valid_to,
        changeReason: version.change_reason, baseDomainCode: version.base_domain_code,
        baseRollupPath: version.base_rollup_path, groupByPath: version.group_by_path,
        groupByAttributeCode: version.group_by_attribute_code,
        numeratorAttributeCode: version.numerator_attribute_code,
        numeratorAggregation: version.numerator_aggregation,
        numeratorDimension: version.numerator_dimension,
        denominatorAttributeCode: version.denominator_attribute_code,
        denominatorAggregation: version.denominator_aggregation,
        denominatorDimension: version.denominator_dimension,
        denominatorScope: version.denominator_scope,
        denominatorSource: version.denominator_source || 'BASE',
        denominatorConstantValue: version.denominator_constant_value,
        groupByDimension: version.group_by_dimension,
        resultTransform: version.result_transform, resultUnit: version.result_unit,
        limitDirection: version.limit_direction,
        softLimitValue: version.soft_limit_value, hardLimitValue: version.hard_limit_value,
        hardLimitAttributeCode: version.hard_limit_attribute_code, softLimitFactor: version.soft_limit_factor,
        defaultSourceScope: version.default_source_scope, isActive: version.is_active,
        conditions: createdConditions.map((c: any) => ({
          id: c.id, appliesTo: c.applies_to, conditionGroup: c.condition_group,
          conditionOrder: c.condition_order, attributeCode: c.attribute_code,
          operator: c.operator, value: c.value,
          compareAttributeCode: c.compare_attribute_code, logicOperator: c.logic_operator,
        })),
        createdAt: version.created_at,
      },
    };
  },
};

const createComplianceScopeAssignment: ToolDefinition = {
  name: 'create_compliance_scope_assignment',
  description: 'Add or carve out one record on a rule. ruleCode comes from list_compliance_rules. The entity must already exist. INCLUDE adds a record when the rule is not for everyone. EXCLUDE removes a record when the rule is for everyone.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      ruleId: { type: 'string', description: 'The rule UUID' },
      ruleCode: { type: 'string', description: 'The rule_code (alternative to ruleId)' },
      scopeType: { type: 'string', enum: ['INCLUDE', 'EXCLUDE'], description: 'INCLUDE to add, EXCLUDE to carve out' },
      entityId: { type: 'string', description: 'UUID of the entity' },
      entityCode: { type: 'string', description: 'Entity code (alternative to entityId)' },
      includeChildren: { type: 'boolean', description: 'Include child entities. Default: false.' },
      notes: { type: 'string', description: 'Optional notes' },
    },
    required: ['scopeType'],
  },
  execute: async (args, supabase) => {
    let ruleId = args.ruleId;
    if (!ruleId && args.ruleCode) {
      const { data: rule, error: lookupError } = await cx(supabase)
        .from('rules').select('id').eq('rule_code', args.ruleCode).single();
      if (lookupError) throw lookupError;
      ruleId = rule.id;
    }
    if (!ruleId) throw new Error('Must provide ruleId or ruleCode');

    let entityId = args.entityId;
    if (!entityId && args.entityCode) {
      const { data: entity, error: entityError } = await supabase
        .from('entity_instances').select('id').eq('entity_code', args.entityCode).single();
      if (entityError) throw entityError;
      entityId = entity.id;
    }
    if (!entityId) throw new Error('Must provide entityId or entityCode');

    const { data, error } = await cx(supabase)
      .from('scope_assignments')
      .insert({
        rule_id: ruleId, scope_type: args.scopeType, entity_id: entityId,
        include_children: args.includeChildren || false, notes: args.notes || null,
      })
      .select().single();
    if (error) throw error;

    return {
      scopeAssignment: {
        id: data.id, ruleId: data.rule_id, scopeType: data.scope_type,
        entityId: data.entity_id, includeChildren: data.include_children,
        notes: data.notes, createdAt: data.created_at,
      },
    };
  },
};

const deleteComplianceScopeAssignment: ToolDefinition = {
  name: 'delete_compliance_scope_assignment',
  description: 'Remove one scope row. id comes from get_compliance_rule. This does not delete the rule or the record.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The scope assignment UUID to delete' },
    },
    required: ['id'],
  },
  execute: async (args, supabase) => {
    const { error } = await cx(supabase)
      .from('scope_assignments').delete().eq('id', args.id);
    if (error) throw error;
    return { success: true, deletedId: args.id };
  },
};

const evaluateComplianceProforma: ToolDefinition = {
  name: 'evaluate_compliance_proforma',
  effect: 'stage',
  description: 'Score any number of buys and sells together against the compliance rules for one fund. Each leg is a security plus a par: positive par buys, negative par sells. A swap is a sell leg and a buy leg in the same call. A multi-tranche deal is one leg per security. Returns a verdict per rule and group. approved is false when the package creates or deepens a hard breach. anchorEntityId is the fund. securityId or securityCode identifies each security. asOfDate is YYYY-MM-DD.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      anchorEntityId: { type: 'string', description: 'Fund entity id the package is scored against' },
      asOfDate: { type: 'string', description: 'Valid-time date (YYYY-MM-DD)' },
      knowledgeDate: { type: 'string', description: 'System/knowledge time (ISO timestamp). Defaults to now.' },
      sourceScope: { type: 'string', description: 'GOLDEN or a source code. Defaults to the rule default.' },
      ruleCodes: { type: 'array', items: { type: 'string' }, description: 'Limit the check to these rule codes. Omit to score every active rule for the fund.' },
      legs: {
        type: 'array',
        description: 'Buys and sells applied together. At least one.',
        items: {
          type: 'object',
          properties: {
            securityId: { type: 'string' },
            securityCode: { type: 'string' },
            par: { type: 'number', description: 'Positive buys the security. Negative sells it.' },
            attributes: { type: 'object', description: 'Extra position attributes, such as expected interest, keyed by attribute code.' },
          },
          required: ['par'],
        },
      },
    },
    required: ['anchorEntityId', 'asOfDate', 'legs'],
  },
  execute: async (args, supabase) => {
    return new ComplianceEngine(supabase).evaluateProforma({
      anchorEntityId: args.anchorEntityId,
      asOfDate: args.asOfDate,
      knowledgeDate: args.knowledgeDate,
      sourceScope: args.sourceScope,
      ruleCodes: args.ruleCodes,
      legs: args.legs || [],
    });
  },
};

const investmentCapacity: ToolDefinition = {
  name: 'investment_capacity',
  effect: 'read',
  description: 'Largest additional par of one security that does not push a rule it worsens through its limit. Null capacity means no rule caps the buy. Zero means a rule blocks it. Pass legs to include other buys and sells in the same package, such as the sale in a swap, and the result is how much of the named security still fits on top of those legs. limitKind is HARD (default) or SOFT. anchorEntityId is the fund. securityId or securityCode is the security being sized.',
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      anchorEntityId: { type: 'string', description: 'Fund entity id' },
      securityId: { type: 'string', description: 'Security to size. Provide this or securityCode.' },
      securityCode: { type: 'string', description: 'Security code to size. Provide this or securityId.' },
      asOfDate: { type: 'string', description: 'Valid-time date (YYYY-MM-DD)' },
      knowledgeDate: { type: 'string', description: 'System/knowledge time (ISO timestamp). Defaults to now.' },
      sourceScope: { type: 'string', description: 'GOLDEN or a source code. Defaults to the rule default.' },
      ruleCodes: { type: 'array', items: { type: 'string' }, description: 'Limit the quote to these rule codes. Omit for every active rule on the fund.' },
      limitKind: { type: 'string', enum: ['HARD', 'SOFT'], description: 'HARD is room before a hard breach. SOFT is room before a warning.' },
      legs: {
        type: 'array',
        description: 'Other buys and sells already in the package. Capacity is additional par of the named security.',
        items: {
          type: 'object',
          properties: {
            securityId: { type: 'string' },
            securityCode: { type: 'string' },
            par: { type: 'number', description: 'Positive buys. Negative sells.' },
            attributes: { type: 'object' },
          },
          required: ['par'],
        },
      },
    },
    required: ['anchorEntityId', 'asOfDate'],
  },
  execute: async (args, supabase) => {
    return new ComplianceEngine(supabase).investmentCapacity({
      anchorEntityId: args.anchorEntityId,
      securityId: args.securityId,
      securityCode: args.securityCode,
      asOfDate: args.asOfDate,
      knowledgeDate: args.knowledgeDate,
      sourceScope: args.sourceScope,
      ruleCodes: args.ruleCodes,
      limitKind: args.limitKind,
      legs: args.legs,
    });
  },
};

export function registerComplianceTools(registry: ToolRegistry): void {
  // Read tools
  registry.registerTool(listComplianceRules);
  registry.registerTool(getComplianceRule);
  registry.registerTool(getComplianceRuleVersion);
  registry.registerTool(evaluateComplianceRule);
  registry.registerTool(evaluateComplianceProforma);
  registry.registerTool(investmentCapacity);
  registry.registerTool(listComplianceBreaches);

  // Write tools
  registry.registerTool(createComplianceRule);
  registry.registerTool(updateComplianceRule);
  registry.registerTool(deleteComplianceRule);
  registry.registerTool(createComplianceRuleVersion);
  registry.registerTool(createComplianceScopeAssignment);
  registry.registerTool(deleteComplianceScopeAssignment);
}
