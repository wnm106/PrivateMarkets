import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';
import { profileAttribute, type ProfiledValue } from '../lib/attribute-profile';

/**
 * Data quality rules from the chat and from workflows.
 *
 * A rule is shared (it checks every client's records and only a tenant admin
 * changes it) or a client's own (people with dq.manage there change it). A
 * client can switch a shared rule off for its own records. Who may do what is
 * decided by the database (dq_rule_save, dq_rule_set_for_client); see
 * supabase/migrations/20261129220000_client_dq_rules.sql.
 *
 * A rule expression is a predicate that is TRUE for the records that FAIL.
 * Rules are derived from every record (analyze_attribute_values) and tried on every
 * record where that finishes in time, or on a random sample (preview_dq_rule).
 */

const RULE_TYPES = ['COMPLETENESS', 'VALIDITY', 'CONSISTENCY', 'TIMELINESS', 'UNIQUENESS'];
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
/** The most records analyze_attribute_values reads, so one call stays bounded. */
const PROFILE_MAX = 50_000;
/** Records per value read: two attributes each stay inside PostgREST's 1,000-row page. */
const VALUE_CHUNK = 400;
/** A sample's size when the whole population cannot be tried in time. */
const DEFAULT_SAMPLE = 200;
const MAX_SAMPLE = 500;

type Row = Record<string, any>;

function mapRule(row: Row) {
  return {
    id: row.id,
    ruleCode: row.rule_code,
    ruleName: row.rule_name,
    domainCode: row.domain_code,
    attributeCode: row.attribute_code ?? null,
    ruleType: row.rule_type,
    severity: row.rule_severity,
    failsWhen: row.rule_expression,
    description: row.rule_description,
    isActive: row.is_active,
    scope: row.client_id ? 'CLIENT' : 'SHARED',
    switchedOffForClient: row.off_for_client === true,
    canChange: row.can_change === true,
    ...(row.own_copy_code ? { ownCopy: row.own_copy_code } : {}),
    ...(row.forked_from_code ? { copiedFrom: row.forked_from_code, sharedRuleChangedSinceCopy: row.shared_changed_since_fork === true } : {}),
    ...(row.gates_golden ? { gatesGolden: true } : {}),
  };
}

const listDQRules: ToolDefinition = {
  name: 'list_dq_rules',
  description:
    'The data quality rules in force for the caller\'s client, so a new one does not duplicate them. domainCode limits it to one entity type from list_domain_types. Each rule has its code, name, type, severity, the expression that marks a failing record, whether it is active, its scope (SHARED: checks every client\'s records and only a tenant admin changes it; CLIENT: this client\'s own), whether this client switched a shared rule off (switchedOffForClient), and whether the caller may change it. A shared rule the client has copied names its copy (ownCopy); a client\'s copy names the shared rule it came from (copiedFrom) and whether that rule has changed since (sharedRuleChangedSinceCopy), which the copy does not follow. gatesGolden marks a rule that also gates the golden source: a source value of its attribute that fails it is held and the next source wins (list_gate_holds lists what it holds).',
  category: 'dq',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Entity type code from list_domain_types' },
      first: { type: 'number', description: 'How many to return. Default 60.' },
    },
  },
  execute: async (args, supabase) => {
    const { data, error } = await supabase.rpc('dq_rules_for_client', { p_domain_code: args.domainCode || null, p_client_id: null });
    if (error) throw error;
    const rules = ((data as Row[] | null) || []).map(mapRule);
    return { rules: rules.slice(0, Math.min(Number(args.first) || 60, 200)), total: rules.length };
  },
};

export async function attributeOf(supabase: any, code: string): Promise<{ id: string; code: string; dataType: string } | null> {
  const { data, error } = await supabase.schema('metadata_register').from('attribute_register')
    .select('id, attribute_code, data_type').ilike('attribute_code', code).limit(1);
  if (error) throw error;
  const row = (data as Row[] | null)?.[0];
  return row ? { id: row.id, code: row.attribute_code, dataType: String(row.data_type || 'STRING') } : null;
}

/** Every active record of a type the caller can read, page by page. */
export async function recordsOf(supabase: any, domainCode: string, max: number): Promise<{ rows: Row[]; total: number }> {
  const rows: Row[] = [];
  let total = 0;
  for (let from = 0; from < max; from += 1000) {
    const { data, error, count } = await supabase.from('master_entities')
      .select('id, entity_code, entity_name', { count: from === 0 ? 'exact' : undefined })
      .eq('domain_code', domainCode).eq('is_active', true).order('id').range(from, Math.min(from + 999, max - 1));
    if (error) throw error;
    if (from === 0) total = count ?? 0;
    rows.push(...((data as Row[] | null) || []));
    if (!data || data.length < 1000) break;
  }
  return { rows, total: Math.max(total, rows.length) };
}

/** The most value rows one read asks for, inside PostgREST's 1,000-row page. */
const VALUE_ROWS = 900;

/** A Known date as the instant the shared reader takes: a day means the end of that day, and none (or a later one) means now. */
export function knowledgeInstant(value: unknown): string {
  const now = new Date().toISOString();
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return now;
  const instant = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw;
  const parsed = Date.parse(instant);
  return Number.isFinite(parsed) && parsed < Date.now() ? new Date(parsed).toISOString() : now;
}

/**
 * The winning value of some attributes on many records on a date, as known at an
 * instant (default now), through the shared reader. Records are read in chunks
 * small enough that every value of every attribute fits one page.
 */
export async function valuesOf(supabase: any, entityIds: string[], attributeIds: string[], asOf: string, knowledge?: string | null): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  const known = knowledgeInstant(knowledge);
  const chunk = Math.max(1, Math.min(VALUE_CHUNK, Math.floor(VALUE_ROWS / Math.max(1, attributeIds.length))));
  for (let index = 0; index < entityIds.length; index += chunk) {
    const { data, error } = await supabase.schema('golden_master').rpc('winning_attribute_values', {
      p_entity_ids: entityIds.slice(index, index + chunk),
      p_attribute_ids: attributeIds,
      p_as_of: asOf,
      p_knowledge: known,
      p_require_text: false,
    });
    if (error) throw new Error(error.message);
    for (const row of (data as Row[] | null) || []) out.set(`${row.entity_id}|${row.attribute_id}`, row);
  }
  return out;
}

function numberOf(row: Row | undefined): number | null {
  if (!row) return null;
  if (row.golden_value_numeric !== null && row.golden_value_numeric !== undefined) return Number(row.golden_value_numeric);
  const text = String(row.golden_value ?? '').trim();
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

function dateOf(row: Row | undefined): string | null {
  if (!row) return null;
  if (row.golden_value_date) return String(row.golden_value_date).slice(0, 10);
  const text = String(row.golden_value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

export function textOf(row: Row | undefined): string | null {
  if (!row) return null;
  const text = row.golden_value ?? row.golden_value_numeric ?? row.golden_value_date ?? null;
  return text === null || text === undefined || String(text).trim() === '' ? null : String(text);
}

export const profileAttributeTool: ToolDefinition = {
  name: 'analyze_attribute_values',
  description:
    `How one attribute's values are spread across EVERY record of a type the caller can read (up to ${PROFILE_MAX.toLocaleString()}), to derive a data quality rule from the data rather than a sample. Returns how many records have a value and examples of those that do not; for numbers the range, percentiles, mean, how many are negative or zero, and outliers beyond three interquartile ranges with examples; for text the distinct values, the most common ones, whether the values look like a closed list, and the common shapes (A for a letter, 9 for a digit) with the values off the main shape; for dates the earliest and latest, and how many fall after the as-of date or before 1900. With compareTo (an earlier date), how each record's value moved since then: the spread of moves, how many moved more than 10%, 25%, 50% and 100%, sign flips, and the largest moves. With groupBy (another attribute code, such as STRATEGY or CURRENCY), the same figures group by group, so a rule can differ where the data does. Values are read as of asOfDate and as known at knowledgeDate, the dates the person has set. Use it before proposing a rule: the bounds, list or shape a rule enforces should come from here, with the records that would fail named.`,
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Entity type code, such as FUND or LOAN.' },
      attributeCode: { type: 'string' },
      asOfDate: { type: 'string', description: 'The date to read values at (YYYY-MM-DD). Default today.' },
      knowledgeDate: { type: 'string', description: 'Read values as known at this date or instant (YYYY-MM-DD or ISO time). Default now.' },
      asOf: { type: 'string', description: 'Older name for asOfDate.' },
      compareTo: { type: 'string', description: 'An earlier date to compare with (YYYY-MM-DD), for moves period over period.' },
      groupBy: { type: 'string', description: 'Another attribute code to break the figures down by.' },
    },
    required: ['domainCode', 'attributeCode'],
  },
  execute: async (args, supabase) => {
    const domainCode = String(args.domainCode || '').trim().toUpperCase();
    const asked = String(args.asOfDate || args.asOf || '').slice(0, 10);
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : new Date().toISOString().slice(0, 10);
    const knowledge = knowledgeInstant(args.knowledgeDate);
    const compareTo = /^\d{4}-\d{2}-\d{2}$/.test(String(args.compareTo || '')) ? String(args.compareTo) : null;
    const attribute = await attributeOf(supabase, String(args.attributeCode || '').trim());
    if (!attribute) throw new Error(`Unknown attribute ${args.attributeCode}. Find it with search_attributes.`);
    const group = args.groupBy ? await attributeOf(supabase, String(args.groupBy).trim()) : null;
    if (args.groupBy && !group) throw new Error(`Unknown attribute ${args.groupBy} to group by.`);

    const records = await recordsOf(supabase, domainCode, PROFILE_MAX);
    if (records.rows.length === 0) return { records: 0, note: `There are no active ${domainCode} records you can read.` };
    const ids = records.rows.map((row) => String(row.id));
    const current = await valuesOf(supabase, ids, [attribute.id, ...(group ? [group.id] : [])], asOf, knowledge);
    const previous = compareTo ? await valuesOf(supabase, ids, [attribute.id], compareTo, knowledge) : null;

    const rows: ProfiledValue[] = records.rows.map((record) => {
      const value = current.get(`${record.id}|${attribute.id}`);
      const before = previous?.get(`${record.id}|${attribute.id}`);
      return {
        entityId: String(record.id),
        entityCode: String(record.entity_code || ''),
        entityName: String(record.entity_name || ''),
        value: textOf(value),
        numeric: numberOf(value),
        date: dateOf(value),
        ...(group ? { group: textOf(current.get(`${record.id}|${group.id}`)) } : {}),
        ...(previous ? { previousNumeric: numberOf(before), previousValue: textOf(before) } : {}),
      };
    });
    return {
      domainCode,
      attributeCode: attribute.code,
      dataType: attribute.dataType,
      asOf,
      knownAt: knowledge,
      ...(compareTo ? { compareTo } : {}),
      ...(group ? { groupBy: group.code } : {}),
      ...(records.total > records.rows.length ? { note: `Profiled ${records.rows.length.toLocaleString()} of ${records.total.toLocaleString()} records.` } : {}),
      ...profileAttribute({ rows, totalRecords: records.rows.length, dataType: attribute.dataType, asOf, compared: Boolean(compareTo), grouped: Boolean(group) }),
    };
  },
};

/** A random sample of record ids of a type, for when the whole population cannot be tried in time. */
async function sampleOf(supabase: any, domainCode: string, size: number): Promise<Row[]> {
  const { rows } = await recordsOf(supabase, domainCode, PROFILE_MAX);
  const pool = [...rows];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(Math.random() * (index + 1));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool.slice(0, size);
}

const previewDQRule: ToolDefinition = {
  name: 'preview_dq_rule',
  description:
    `Try a data quality rule expression on real records before proposing it. The expression is TRUE for a record that FAILS, written against lowercase attribute codes, for example "price < 0" or "maturity_date < issue_date". It is tried on every active record of domainCode you can read; when that cannot finish in time it is tried on a random sample (sampleSize, default ${DEFAULT_SAMPLE}, at most ${MAX_SAMPLE}) and says so. Returns how many records were tried, how many would fail, whether that was all of them or a sample, and up to 10 failing records with their values; or the database error when the expression is not valid. Nothing is saved.`,
  category: 'dq',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string', description: 'Entity type code from list_domain_types' },
      ruleExpression: { type: 'string', description: 'Conditions that raise the exception, for example MARKET_CAP < 0. A record fails when it meets every AND condition of any OR group. A blank value meets no condition about its value; test a blank only with ATTRIBUTE IS NULL.' },
      attributeCode: { type: 'string', description: 'The attribute the rule is about, when it has one' },
      sampleSize: { type: 'number', description: `Records to sample if the whole population cannot be tried in time. Default ${DEFAULT_SAMPLE}.` },
    },
    required: ['domainCode', 'ruleExpression'],
  },
  execute: async (args, supabase) => {
    const domainCode = String(args.domainCode || '').trim().toUpperCase();
    const columns = args.attributeCode ? [String(args.attributeCode).toLowerCase()] : null;
    const full = await supabase.rpc('dq_rule_preview', {
      p_domain_code: domainCode,
      p_expression: args.ruleExpression,
      p_attribute_code: args.attributeCode || null,
      p_columns: columns,
      p_as_of: null,
      p_outcome: 'FAIL',
      p_limit: 10,
      p_offset: 0,
    });
    if (!full.error) {
      const preview = (full.data || {}) as Row;
      const tried = Number(preview.total) || 0;
      const failing = Number(preview.failed) || 0;
      return {
        valid: true,
        population: 'ALL',
        sampled: tried,
        wouldFail: failing,
        examples: ((preview.rows as Row[] | undefined) || []).map((row) => ({ code: row.entityCode, name: row.entityName, value: row.actualValue ?? null })),
        note: tried === 0 ? `There are no active ${domainCode} records to try it on.` : failing === tried ? 'Every record fails. The expression may be the wrong way round: it must be true for records that FAIL.' : undefined,
      };
    }
    // An expression the database refuses is reported as such; only a timeout falls back to a sample.
    if (!/statement timeout|canceling statement/i.test(full.error.message)) {
      return { valid: false, error: full.error.message, hint: 'Write the expression against lowercase attribute codes, and make it true for the records that fail.' };
    }

    let attributeId: string | null = null;
    if (args.attributeCode) attributeId = (await attributeOf(supabase, String(args.attributeCode)))?.id ?? null;
    const size = Math.min(Math.max(Number(args.sampleSize) || DEFAULT_SAMPLE, 10), MAX_SAMPLE);
    const records = await sampleOf(supabase, domainCode, size);
    const failing: Array<{ code: string; name: string }> = [];
    for (const record of records) {
      const { data, error } = await supabase.schema('data_quality').rpc('failure_predicate_matches', {
        p_expression: args.ruleExpression,
        p_entity_id: record.id,
        p_extra_attribute_id: attributeId,
      });
      if (error) return { valid: false, error: error.message, hint: 'Write the expression against lowercase attribute codes, and make it true for the records that fail.' };
      if (data === true) failing.push({ code: record.entity_code, name: record.entity_name });
    }
    return {
      valid: true,
      population: 'SAMPLE',
      sampled: records.length,
      wouldFail: failing.length,
      examples: failing.slice(0, 10),
      note: `The whole population could not be tried in time, so this is a random sample of ${records.length}. Say so when you rely on it.`,
    };
  },
};

const RULE_PROPERTIES = {
  ruleName: { type: 'string' },
  domainCode: { type: 'string' },
  attributeCode: { type: 'string' },
  ruleType: { type: 'string', enum: RULE_TYPES },
  severity: { type: 'string', enum: SEVERITIES },
  ruleExpression: { type: 'string', description: 'Conditions that raise the exception, for example MARKET_CAP < 0. A record fails when it meets every AND condition of any OR group. A blank value meets no condition about its value; test a blank only with ATTRIBUTE IS NULL.' },
  ruleDescription: { type: 'string' },
  thresholdValue: { type: 'number' },
} as const;

async function saveRule(supabase: any, id: string | null, scope: string | null, args: Record<string, any>) {
  if (args.ruleType && !RULE_TYPES.includes(args.ruleType)) throw new Error(`ruleType must be one of ${RULE_TYPES.join(', ')}`);
  if (args.severity && !SEVERITIES.includes(args.severity)) throw new Error(`severity must be one of ${SEVERITIES.join(', ')}`);
  const { data, error } = await supabase.rpc('dq_rule_save', {
    p_id: id,
    p_scope: scope,
    p_client_id: null,
    p_rule_code: id ? null : String(args.ruleCode || '').trim(),
    p_rule_name: args.ruleName ?? null,
    p_domain_code: args.domainCode ?? null,
    p_attribute_code: args.attributeCode ?? null,
    p_rule_type: args.ruleType ?? null,
    p_severity: args.severity ?? null,
    p_rule_expression: args.ruleExpression ?? null,
    p_rule_description: args.ruleDescription ?? null,
    p_threshold_value: args.thresholdValue ?? null,
    p_is_active: typeof args.isActive === 'boolean' ? args.isActive : null,
    p_auto_remediate: typeof args.autoRemediate === 'boolean' ? args.autoRemediate : null,
  });
  if (error) throw error;
  return { rule: mapRule(data as Row) };
}

const createDQRule: ToolDefinition = {
  name: 'create_dq_rule',
  description: `Create a data quality rule. Call list_dq_rules first so you do not duplicate one, and preview_dq_rule so the expression is known to run. scope is CLIENT (default: checks only the caller's client's records; needs dq.manage) or SHARED (checks every client's records; tenant admins only). ruleType is ${RULE_TYPES.join(', ')}. severity is ${SEVERITIES.join(', ')}. ruleExpression describes the exception: TRUE for records that FAIL. A blank value meets no condition about its value, so write MARKET_CAP < 0, not MARKET_CAP IS NULL OR MARKET_CAP < 0; whether a field must be present is the attribute's required flag. domainCode comes from list_domain_types and attributeCode from search_attributes.`,
  category: 'dq-admin',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'Unique UPPER_SNAKE code' },
      scope: { type: 'string', enum: ['CLIENT', 'SHARED'] },
      ...RULE_PROPERTIES,
      autoRemediate: { type: 'boolean' },
    },
    required: ['ruleCode', 'ruleName', 'domainCode', 'ruleType', 'severity', 'ruleExpression'],
  },
  execute: async (args, supabase) => saveRule(supabase, null, args.scope === 'SHARED' ? 'SHARED' : 'CLIENT', args),
};

const saveDQRule: ToolDefinition = {
  name: 'save_dq_rule',
  description:
    'Create or change one of the caller\'s client\'s own data quality rules, for attributes of the client\'s own or a tolerance that differs from the shared rules. Name an existing client rule by ruleCode to change it, giving only what changes (ruleExpression, severity, ruleType, ruleName, ruleDescription, isActive); or give a new ruleCode with ruleName, domainCode and ruleExpression to create one. It cannot change a shared rule: use suggest_dq_rule_change for that, or set_dq_rule_for_client to switch a shared rule off for this client. Derive the rule with analyze_attribute_values and try it with preview_dq_rule first.',
  category: 'dq-admin',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { ruleCode: { type: 'string' }, ...RULE_PROPERTIES, isActive: { type: 'boolean' } },
    required: ['ruleCode'],
  },
  execute: async (args, supabase) => {
    const code = String(args.ruleCode || '').trim().toUpperCase();
    const { data, error } = await supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null });
    if (error) throw error;
    const found = ((data as Row[] | null) || []).find((row) => String(row.rule_code).toUpperCase() === code);
    if (found && !found.client_id) throw new Error(`${code} is a shared rule. Suggest the change with suggest_dq_rule_change, or switch it off for this client with set_dq_rule_for_client.`);
    if (!found && (!args.ruleName || !args.domainCode || !args.ruleExpression)) throw new Error(`There is no client rule ${code}. A new rule needs ruleName, domainCode and ruleExpression.`);
    return saveRule(supabase, found ? String(found.id) : null, found ? null : 'CLIENT', { ...args, ruleCode: code });
  },
};

const setDQRuleForClient: ToolDefinition = {
  name: 'set_dq_rule_for_client',
  description:
    'Switch a shared data quality rule off (active false) or back on (active true) for the caller\'s client\'s records only. Other clients are not affected. Switching off needs a reason a reviewer can read. Use it when a shared rule does not suit this client, usually together with save_dq_rule for the client\'s own version.',
  category: 'dq-admin',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: { ruleCode: { type: 'string' }, active: { type: 'boolean' }, reason: { type: 'string' } },
    required: ['ruleCode', 'active'],
  },
  execute: async (args, supabase) => {
    const code = String(args.ruleCode || '').trim().toUpperCase();
    const { data, error } = await supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null });
    if (error) throw error;
    const found = ((data as Row[] | null) || []).find((row) => String(row.rule_code).toUpperCase() === code && !row.client_id);
    if (!found) throw new Error(`There is no shared rule ${code}.`);
    const result = await supabase.rpc('dq_rule_set_for_client', { p_rule_id: found.id, p_active: args.active === true, p_reason: args.reason || null, p_client_id: null });
    if (result.error) throw result.error;
    return { rule: mapRule(result.data as Row) };
  },
};

const forkDQRule: ToolDefinition = {
  name: 'fork_dq_rule',
  description:
    'Make the caller\'s client\'s own copy of a shared data quality rule, in one step: the copy gets the code <CODE>_OWN (a number is added if taken), the same expression, type, severity and entity type, and the shared rule is switched off for this client with the reason. Other clients are not affected. Then change the copy with save_dq_rule. Use it when a shared rule nearly suits this client but needs a different tolerance; to drop a shared rule without a replacement use set_dq_rule_for_client. A client has at most one copy of each shared rule. Needs dq.manage.',
  category: 'dq-admin',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      ruleCode: { type: 'string', description: 'Code of the shared rule to copy' },
      reason: { type: 'string', description: 'Why the shared rule does not suit this client, shown beside it' },
    },
    required: ['ruleCode', 'reason'],
  },
  execute: async (args, supabase) => {
    const code = String(args.ruleCode || '').trim().toUpperCase();
    const { data, error } = await supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null });
    if (error) throw error;
    const found = ((data as Row[] | null) || []).find((row) => String(row.rule_code).toUpperCase() === code && !row.client_id);
    if (!found) throw new Error(`There is no shared rule ${code}.`);
    const result = await supabase.rpc('dq_rule_fork', { p_rule_id: found.id, p_reason: args.reason || null, p_client_id: null });
    if (result.error) throw result.error;
    return { rule: mapRule(result.data as Row) };
  },
};

export function registerDQRuleTools(registry: ToolRegistry): void {
  registry.registerTool(listDQRules);
  registry.registerTool(profileAttributeTool);
  registry.registerTool(previewDQRule);
  registry.registerTool(createDQRule);
  registry.registerTool(saveDQRule);
  registry.registerTool(setDQRuleForClient);
  registry.registerTool(forkDQRule);
}
