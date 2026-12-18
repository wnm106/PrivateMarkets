import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';
import { DEFAULT_GROUPS, MAX_GROUPS, missingGroupsOf, patternAttributeCodes, patternGroups, planAttributeCodes, planGroups, rankGroups, type PlanGroup } from '@tapestrai/graphql/src/lib/dq-review-plan';
import { readPatterns } from '@tapestrai/graphql/src/lib/dq-patterns';
import { allGroupMembers, groupMembers } from '@tapestrai/graphql/src/lib/dq-review-members';
import { attributeOf, profileAttributeTool, textOf, valuesOf } from './dq-rule-tools';

/**
 * What the data quality reviewer needs beyond the data quality checks: where an
 * attribute is used, so a gap is weighed by what it breaks, and a way to ask
 * for a rule change. Data quality rules are shared by every client and only a
 * tenant admin changes them, so a client's reviewer files a suggestion, which a
 * tenant admin accepts or declines. See supabase/migrations/20261129210000_dq_reviewer.sql.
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
    'File a suggestion to add, change or retire a data quality rule. Rules are shared by every client, so this does not change the rule: it files the suggestion for a tenant admin to accept or decline, and a second suggestion for the same rule refreshes the first. kind is NEW_RULE (needs ruleName, domainCode, ruleExpression; ruleCode must be new), CHANGE_RULE (give only what changes: ruleExpression, severity, ruleType, ruleName, ruleDescription) or RETIRE_RULE. ruleExpression is TRUE for records that FAIL, against lowercase attribute codes; try it with preview_dq_rule first and put what it found in observed. Name an existing rule by its display name, never its code, in the target label, summary, rationale and evidence; ruleCode is only how the tool finds it. rationale says what you saw in the data that calls for the change; evidence lists the facts, each with where it came from.',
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

// ---------------------------------------------------------------------------
// Review plans: the reviewer works on groups of the same failure, not on
// records one at a time. See packages/graphql/src/lib/dq-review-plan.ts.
// ---------------------------------------------------------------------------

type PlanRow = Record<string, any>;

/** How many records of a group the pack names as samples. */
const PACK_SAMPLES = 6;
/** The most records a group lists for a change to cover. */
const MEMBERS_MAX = 2000;
/** Attributes read when counting missing values within chosen records, at most. */
const MISSING_READS = 60;

function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

async function readDashboard(supabase: any, args: Record<string, unknown>, asOf: string): Promise<PlanRow> {
  const ids = idList(args.entityIds);
  const { data, error } = await supabase.rpc('data_quality_dashboard', {
    p_domain_code: args.domainCode || null,
    p_from_date: null,
    p_to_date: asOf,
    p_knowledge_date: null,
    p_entity_id: ids.length === 1 ? ids[0] : null,
    p_sections: [],
  });
  if (error) throw error;
  return (data || {}) as PlanRow;
}

async function readPlan(supabase: any, args: Record<string, unknown>, asOf: string) {
  const read = await readDashboard(supabase, args, asOf);
  // What the latest data profile found in data no rule measures: PATTERN groups, ranked with the rest.
  const patterns = await readPatterns(supabase, { withMembers: true });
  const dashboard: PlanRow = { ...read, patterns: patterns.findings };
  const codes = [...new Set([...planAttributeCodes(dashboard), ...patternAttributeCodes(patterns.findings)])].slice(0, 60);
  const usage = codes.length > 0 ? await supabase.rpc('dq_attribute_usage', { p_attribute_codes: codes }) : { data: [], error: null };
  if (usage.error) throw usage.error;
  const ids = idList(args.entityIds);
  const ruleCodes = idList(args.ruleCodes);
  // Records chosen by a run (a record's page, or new failures) keep the required values they miss.
  const missingWithin = ids.length === 1 ? 'as-read' as const : ids.length > 1 && ruleCodes.length === 0 ? await missingAmong(supabase, dashboard, ids, asOf) : null;
  const rows = (usage.data as PlanRow[] | null) || [];
  const groups = rankGroups([
    ...planGroups(dashboard, rows, { entityIds: ids, ruleCodes, missingWithin }),
    ...patternGroups(patterns.findings, rows, { entityIds: ids, ruleCodes, domainCode: typeof args.domainCode === 'string' ? args.domainCode : null }),
  ]);
  return { dashboard, groups };
}

/** How many of the chosen records miss each required attribute, by MISSING group key: one read per attribute missing anywhere. */
async function missingAmong(supabase: any, dashboard: PlanRow, ids: string[], asOf: string): Promise<Map<string, number>> {
  const wanted = missingGroupsOf(dashboard).slice(0, MISSING_READS);
  const groups = wanted.map((group) => ({ key: group.key, kind: 'MISSING' as const, ruleCode: null, domainCode: group.domainCode, attributeCode: group.attributeCode }));
  const members = await allGroupMembers(supabase, dashboard, groups as PlanGroup[], asOf, ids);
  return new Map([...members.entries()].filter(([, rows]) => rows.length > 0).map(([key, rows]) => [key, rows.length]));
}

/** The records in one group: who fails the rule, or who lacks the attribute. */

/** The profile of the group's attribute across every record of its type, cut to what decides a fix. */
async function profileOf(supabase: any, group: PlanGroup, asOf: string, knowledgeDate: unknown): Promise<unknown> {
  if (!group.attributeCode || !group.domainCode) return null;
  try {
    const profile = (await profileAttributeTool.execute({ domainCode: group.domainCode, attributeCode: group.attributeCode, asOfDate: asOf, knowledgeDate }, supabase)) as PlanRow;
    const text = JSON.stringify(profile);
    return text.length <= 3000 ? profile : { ...Object.fromEntries(Object.entries(profile).filter(([key]) => !/examples|outliers|offShape/i.test(key))), note: 'Examples left out to keep the pack short; analyze_attribute_values has them.' };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Narrows a group to what one run of a full pass was given. The run's input carries both. */
const PASS_ARGS: Record<string, { type: 'string' | 'number'; description: string }> = {
  passId: { type: 'string', description: 'The full pass this run belongs to (input.pass.id). With passRun, only the records this run was given: new to the reviewer, or changed since it last saw them.' },
  passRun: { type: 'number', description: 'The run\'s place in the full pass (input.pass.run).' },
};

/**
 * The records one run of a full pass was given for a group, or null when the
 * run is not part of a pass. Null too when nothing is recorded for it (the run
 * started before its records were written, or the database does not keep them
 * yet): the run then covers the whole group, which costs more but misses nothing.
 */
async function passRecords(supabase: any, args: Record<string, unknown>, groupKey: string): Promise<Set<string> | null> {
  const passId = String(args.passId || '');
  const run = Math.trunc(Number(args.passRun));
  if (!/^[0-9a-f-]{36}$/i.test(passId) || !(run > 0)) return null;
  const { data, error } = await supabase.rpc('dq_reviewer_pass_records', { p_pass_id: passId, p_pass_run: run, p_group_key: groupKey });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null;
    throw error;
  }
  const ids = Array.isArray(data) ? data.map(String) : [];
  return ids.length > 0 ? new Set(ids) : null;
}

const getDqReviewPlan: ToolDefinition = {
  name: 'get_dq_review_plan',
  description:
    'The data quality failures in scope, grouped: one group per rule failing on one entity type, one per required attribute missing on one type, and one per data pattern (PATTERN: what the latest data profile found in data no rule measures, such as an outlier, a value off its usual format, or a value that belongs to another kind of record), ranked by impact (records affected, rule severity or how sure the pattern is, and how much reads the attribute). A PATTERN group\'s pack has pattern: what was found, the evidence, and a candidate rule expression when one can be written. With groups (keys from an earlier plan) it builds an evidence pack for each: the records affected and checked, the failing values most often seen, what reads the attribute, its profile across every record of the type, the rule as written, and a few sample records to read in full. Without groups it packs the top maxGroups (default 5). The other groups are listed with their counts. Use it first: decide each group once, from its pack, and propose one change for the whole group with propose_group_change.',
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Entity type code, to limit the plan to one type.' },
      entityIds: { type: 'array', items: { type: 'string' }, description: 'Only these records.' },
      ruleCodes: { type: 'array', items: { type: 'string' }, description: 'Only these rules.' },
      groups: { type: 'array', items: { type: 'string' }, description: 'The group keys to pack, from an earlier plan.' },
      maxGroups: { type: 'number', description: `How many groups to pack when groups is not given. Default ${DEFAULT_GROUPS}, at most ${MAX_GROUPS}.` },
      ...PASS_ARGS,
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Default today.' },
      knowledgeDate: { type: 'string', description: 'Read profiles as known at this date or instant. Default now.' },
    },
  },
  execute: async (args, supabase) => {
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(args.asOfDate || '')) ? String(args.asOfDate) : isoToday();
    const { dashboard, groups } = await readPlan(supabase, args, asOf);
    const wanted = idList(args.groups).map((key) => key.toUpperCase());
    const max = Math.min(MAX_GROUPS, Math.max(1, Math.trunc(Number(args.maxGroups)) || DEFAULT_GROUPS));
    const chosen = wanted.length > 0 ? groups.filter((group) => wanted.includes(group.key.toUpperCase())).slice(0, MAX_GROUPS) : groups.slice(0, max);
    const rules = new Map(((dashboard.quality as PlanRow[] | undefined) || []).map((rule) => [String(rule.ruleCode || '').toUpperCase(), rule]));
    const packs = [];
    for (const group of chosen) {
      const all = await groupMembers(supabase, dashboard, group, asOf, idList(args.entityIds));
      // A full pass remembers a data pattern as one finding, so its run covers all of the pattern's records.
      const given = group.kind === 'PATTERN' ? null : await passRecords(supabase, args, group.key);
      const members = given ? all.filter((row) => given.has(row.id)) : all;
      const rule = group.ruleCode ? rules.get(group.ruleCode.toUpperCase()) : null;
      packs.push({
        ...group,
        records: members.length || group.records,
        ...(given ? { inGroup: all.length, onlyNewOrChanged: `This run covers the ${members.length} of the group's ${all.length} records that are new to the reviewer or whose value changed since it last saw them. The others were reviewed before; leave them.` } : {}),
        rule: rule ? { failsWhen: rule.ruleExpression ?? null, description: rule.ruleDescription ?? null, passing: rule.passingCount ?? null, accepted: rule.acceptedCount ?? null } : null,
        ...(group.pattern ? {
          pattern: {
            kind: group.pattern.kind,
            whatWasFound: group.pattern.summary,
            candidateRule: group.pattern.expression,
            readWith: group.pattern.otherAttributeCode,
            evidence: group.pattern.evidence,
            readOn: group.pattern.population,
            strength: group.pattern.strength,
            note: 'No rule checks this yet. Decide whether it calls for a rule (try candidateRule with preview_dq_rule first), fixes to its records, or is normal for this data (set_data_pattern_status, with the reason).',
          },
        } : {}),
        profile: await profileOf(supabase, group, asOf, args.knowledgeDate),
        samples: members.slice(0, PACK_SAMPLES),
        note: members.length > PACK_SAMPLES ? `${members.length - PACK_SAMPLES} more records in this group; get_dq_group_members lists them${given ? ' (pass passId and passRun to list only this run\'s)' : ''}, and can narrow them by another attribute.` : null,
      });
    }
    const picked = new Set(chosen.map((group) => group.key));
    return {
      asOfDate: asOf,
      totalGroups: groups.length,
      totalRecords: groups.reduce((sum, group) => sum + group.records, 0),
      groups: packs,
      otherGroups: groups.filter((group) => !picked.has(group.key)).slice(0, 25).map((group) => ({ key: group.key, label: group.label, domainCode: group.domainCode, records: group.records, why: group.why })),
    };
  },
};

const getDqGroupMembers: ToolDefinition = {
  name: 'get_dq_group_members',
  description:
    'The records in one group of a review plan, with each one\'s failing value. With where, only those whose value of another attribute matches: equals, startsWith or contains (case does not matter), or isBlank. Use it to see which records a group change would cover, or to split a group, for example the positions whose coupon contains "S +" (SOFR) from those on "E +" (EURIBOR). Lists at most 2,000.',
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      groupKey: { type: 'string', description: 'A group key from get_dq_review_plan.' },
      domainCode: { type: 'string' },
      entityIds: { type: 'array', items: { type: 'string' }, description: 'Only these records.' },
      ...PASS_ARGS,
      where: {
        type: 'object',
        properties: {
          attributeCode: { type: 'string' },
          equals: { type: 'string' },
          startsWith: { type: 'string' },
          contains: { type: 'string' },
          isBlank: { type: 'boolean' },
        },
        required: ['attributeCode'],
      },
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Default today.' },
    },
    required: ['groupKey'],
  },
  execute: async (args, supabase) => members(args, supabase),
};

/** The records of a group, narrowed by where. Shared by the tool and propose_group_change. */
async function members(args: Record<string, unknown>, supabase: any) {
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(args.asOfDate || '')) ? String(args.asOfDate) : isoToday();
  const key = String(args.groupKey || '').toUpperCase();
  const [kind, , domain] = key.split(':');
  const { dashboard, groups } = await readPlan(supabase, { domainCode: args.domainCode || (domain && domain !== 'ALL' ? domain : null), entityIds: args.entityIds }, asOf);
  const group = groups.find((candidate) => candidate.key.toUpperCase() === key);
  if (!group || (kind !== 'RULE' && kind !== 'MISSING' && kind !== 'PATTERN')) throw new Error(`No group ${args.groupKey} in scope today. Read get_dq_review_plan for the current keys.`);
  let rows = await groupMembers(supabase, dashboard, group, asOf, idList(args.entityIds));
  const given = group.kind === 'PATTERN' ? null : await passRecords(supabase, args, group.key);
  if (given) rows = rows.filter((row) => given.has(row.id));
  const where = args.where && typeof args.where === 'object' ? (args.where as PlanRow) : null;
  let narrowed: string | null = null;
  if (where?.attributeCode) {
    const attribute = await attributeOf(supabase, String(where.attributeCode));
    if (!attribute) throw new Error(`Unknown attribute ${where.attributeCode}.`);
    const values = await valuesOf(supabase, rows.map((row) => String(row.id)), [attribute.id], asOf);
    const test = (value: string | null) => {
      const text = (value ?? '').toLowerCase();
      if (where.isBlank === true) return text === '';
      if (typeof where.equals === 'string') return text === where.equals.toLowerCase();
      if (typeof where.startsWith === 'string') return text.startsWith(where.startsWith.toLowerCase());
      if (typeof where.contains === 'string') return text.includes(where.contains.toLowerCase());
      return true;
    };
    rows = rows
      .map((row) => ({ ...row, whereValue: textOf(values.get(`${row.id}|${attribute.id}`)) }))
      .filter((row) => test(row.whereValue));
    narrowed = attribute.code;
  }
  return {
    group: { key: group.key, label: group.label, attributeCode: group.attributeCode, domainCode: group.domainCode, kind: group.kind },
    narrowedBy: narrowed,
    count: rows.length,
    records: rows.slice(0, MEMBERS_MAX),
    cut: rows.length > MEMBERS_MAX ? rows.length - MEMBERS_MAX : 0,
  };
}

export function registerDqReviewerTools(registry: ToolRegistry): void {
  registry.registerTool(getAttributeUsage);
  registry.registerTool(suggestDqRuleChange);
  registry.registerTool(listDqRuleSuggestions);
  registry.registerTool(getDqReviewPlan);
  registry.registerTool(getDqGroupMembers);
}
