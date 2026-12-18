import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';
import { recordsOf, textOf, valuesOf, knowledgeInstant } from './dq-rule-tools';
import { coverageTotals, normFinding, profileType, type Finding, type ProfileAttribute, type ProfileNorm, type ProfileRecord, type ProfileRule, type TypeCoverage } from '@tapestrai/graphql/src/lib/data-profile';
import { usageByAttribute } from '@tapestrai/graphql/src/lib/dq-review-plan';
import { kindWords, readPatterns } from '@tapestrai/graphql/src/lib/dq-patterns';

/**
 * Data patterns (docs/DATA_PATTERNS.md): the data quality review of data no rule
 * measures. runDataProfile reads every attribute of every record type the
 * caller can read, as of a date and as known at an instant, through the shared
 * value reader, works out what looks wrong (packages/graphql/src/lib/data-profile.ts),
 * checks the industry norms with the rule interpreter (dq_rule_preview), and
 * stores the findings (dq_profile_save). The job worker runs it (job dq.profile)
 * as the client's workflow service account. The tools let the assistant and the
 * data quality reviewer read the findings and decide one.
 */

type Row = Record<string, any>;

/** The most records of one type a profile reads. */
const RECORDS_MAX = 20_000;
/** Value reads in flight at once. */
const PARALLEL = 4;
/** How far back a move is measured: a quarter. */
const COMPARE_MONTHS = 3;

interface TypeAttributes {
  domainCode: string;
  attributes: Array<ProfileAttribute & { id: string }>;
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** The same day some months earlier, kept inside the month (31 March back a quarter is 31 December). */
export function monthsBefore(asOf: string, months: number): string {
  const [year, month, day] = asOf.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 - months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return isoDate(target);
}

/** Every record type with a template, and the attributes its templates hold. Restricted attributes are left out: a finding would show their values. */
async function typesAndAttributes(supabase: any): Promise<TypeAttributes[]> {
  const { data, error } = await supabase
    .from('domain_templates')
    .select('domain_code, is_active, template_attribute_assignments ( is_required, attribute_register ( id, attribute_code, attribute_name, data_type, is_time_varying, is_derived, restricted_permission ) )');
  if (error) throw error;
  const byType = new Map<string, Map<string, ProfileAttribute & { id: string }>>();
  for (const template of (data as Row[] | null) || []) {
    if (template.is_active === false || !template.domain_code) continue;
    const domainCode = String(template.domain_code).toUpperCase();
    const attributes = byType.get(domainCode) || new Map();
    for (const assignment of (template.template_attribute_assignments as Row[] | undefined) || []) {
      const attribute = assignment.attribute_register as Row | null;
      if (!attribute?.id || attribute.restricted_permission) continue;
      const code = String(attribute.attribute_code).toUpperCase();
      const had = attributes.get(code);
      attributes.set(code, {
        id: String(attribute.id),
        code,
        name: String(attribute.attribute_name || code),
        dataType: String(attribute.data_type || 'STRING').toUpperCase(),
        timeVarying: attribute.is_time_varying === true,
        derived: attribute.is_derived === true,
        required: (had?.required ?? false) || assignment.is_required === true,
        usedBy: 0,
        readBy: [],
      });
    }
    byType.set(domainCode, attributes);
  }
  return [...byType.entries()].map(([domainCode, attributes]) => ({ domainCode, attributes: [...attributes.values()] }));
}

/** The rules in force for the client: its own active rules, and active shared rules it has not switched off. */
async function rulesInForce(supabase: any): Promise<ProfileRule[]> {
  const { data, error } = await supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null });
  if (error) throw error;
  return ((data as Row[] | null) || [])
    .filter((row) => row.is_active !== false && !(row.client_id == null && row.off_for_client === true))
    .map((row) => ({ expression: String(row.rule_expression || ''), attributeCode: row.attribute_code ?? null, domainCode: row.domain_code ?? null }));
}

/** What reads each attribute, a few dozen at a time. */
async function usageOf(supabase: any, codes: string[]) {
  const rows: Row[] = [];
  for (let start = 0; start < codes.length; start += 40) {
    const { data, error } = await supabase.rpc('dq_attribute_usage', { p_attribute_codes: codes.slice(start, start + 40) });
    if (error) throw error;
    rows.push(...((data as Row[] | null) || []));
  }
  return usageByAttribute(rows);
}

async function pooled<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await work(items[index]);
    }
  }));
  return out;
}

/** The values of many records, split so several reads run at once. */
async function valuesInParallel(supabase: any, ids: string[], attributeIds: string[], asOf: string, knowledge: string) {
  const size = Math.max(50, Math.ceil(ids.length / PARALLEL));
  const parts: string[][] = [];
  for (let start = 0; start < ids.length; start += size) parts.push(ids.slice(start, start + size));
  const maps = await pooled(parts, PARALLEL, (part) => valuesOf(supabase, part, attributeIds, asOf, knowledge));
  const out = new Map<string, Row>();
  for (const map of maps) for (const [key, row] of map) out.set(key, row);
  return out;
}

export interface ProfileOutcome {
  asOf: string;
  knowledge: string;
  compareTo: string;
  recordTypes: number;
  attributes: number;
  records: number;
  valuesRead: number;
  coverage: TypeCoverage[];
  findings: Finding[];
  notes: string[];
}

/** Profiles every record type the caller can read. Reads only; storing is saveDataProfile's. */
export async function profileData(supabase: any, options: { asOf?: string | null; knowledge?: string | null; domainCodes?: string[] | null; log?: (line: string) => void } = {}): Promise<ProfileOutcome> {
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(options.asOf || '').slice(0, 10)) ? String(options.asOf).slice(0, 10) : isoDate(new Date());
  const knowledge = knowledgeInstant(options.knowledge);
  const compareTo = monthsBefore(asOf, COMPARE_MONTHS);
  const wanted = options.domainCodes && options.domainCodes.length ? new Set(options.domainCodes.map((code) => code.toUpperCase())) : null;
  const types = (await typesAndAttributes(supabase)).filter((type) => !wanted || wanted.has(type.domainCode));
  const rules = await rulesInForce(supabase);
  const usage = await usageOf(supabase, [...new Set(types.flatMap((type) => type.attributes.map((attribute) => attribute.code)))]);
  const notes: string[] = [];
  const coverage: TypeCoverage[] = [];
  const findings: Finding[] = [];
  let records = 0;
  let valuesRead = 0;
  const profiled = new Set<string>();

  for (const type of types) {
    if (type.attributes.length === 0) continue;
    const list = await recordsOf(supabase, type.domainCode, RECORDS_MAX);
    if (list.rows.length === 0) continue;
    if (list.total > list.rows.length) notes.push(`${type.domainCode}: profiled ${list.rows.length.toLocaleString('en-US')} of ${list.total.toLocaleString('en-US')} records.`);
    const ids = list.rows.map((row) => String(row.id));
    const byId = new Map(type.attributes.map((attribute) => [attribute.id, attribute.code]));
    const current = await valuesInParallel(supabase, ids, type.attributes.map((attribute) => attribute.id), asOf, knowledge);
    const moving = type.attributes.filter((attribute) => attribute.timeVarying && ['NUMBER', 'DECIMAL', 'INTEGER', 'CURRENCY', 'PERCENTAGE'].includes(attribute.dataType));
    const before = moving.length ? await valuesInParallel(supabase, ids, moving.map((attribute) => attribute.id), compareTo, knowledge) : new Map<string, Row>();
    valuesRead += current.size + before.size;
    const recordsOfType: ProfileRecord[] = list.rows.map((row) => ({ id: String(row.id), code: String(row.entity_code || ''), name: String(row.entity_name || ''), values: {}, ...(moving.length ? { previous: {} } : {}) }));
    const index = new Map(recordsOfType.map((record) => [record.id, record]));
    for (const [key, row] of current) {
      const [entityId, attributeId] = key.split('|');
      const record = index.get(entityId);
      const code = byId.get(attributeId);
      if (record && code) record.values[code] = textOf(row);
    }
    for (const [key, row] of before) {
      const [entityId, attributeId] = key.split('|');
      const record = index.get(entityId);
      const code = byId.get(attributeId);
      if (record?.previous && code) record.previous[code] = textOf(row);
    }
    const attributes = type.attributes.map((attribute) => ({ ...attribute, usedBy: usage.get(attribute.code)?.usedBy ?? 0, readBy: usage.get(attribute.code)?.readBy ?? [] }));
    const result = profileType({ domainCode: type.domainCode, asOf, compareTo, attributes, records: recordsOfType, rules });
    if (result.coverage.attributes === 0) continue;
    coverage.push(result.coverage);
    findings.push(...result.findings);
    records += recordsOfType.length;
    profiled.add(type.domainCode);
    options.log?.(`${type.domainCode}: ${recordsOfType.length} records, ${result.findings.length} findings`);
  }

  // Industry norms, read by the rule interpreter on every record of their type, as of the profile's date.
  const norms = await supabase.rpc('dq_profile_norms', { p_client_id: null });
  if (norms.error) throw norms.error;
  for (const norm of ((norms.data as ProfileNorm[] | null) || []).filter((each) => profiled.has(String(each.domainCode).toUpperCase()))) {
    const preview = await supabase.rpc('dq_rule_preview', {
      p_domain_code: norm.domainCode, p_expression: norm.expression, p_attribute_code: null, p_columns: null,
      p_as_of: asOf, p_outcome: 'FAIL', p_limit: 200, p_offset: 0,
    });
    if (preview.error) {
      notes.push(`Norm "${norm.name}" could not be checked: ${preview.error.message}`);
      continue;
    }
    const body = (preview.data || {}) as Row;
    const found = normFinding(norm, { total: Number(body.total) || 0, failed: Number(body.failed) || 0, rows: (body.rows as Row[] | undefined) || [] }, rules);
    if (found) {
      findings.push(found);
      const row = coverage.find((each) => each.domainCode === found.domainCode);
      if (row) row.findings += 1;
    }
  }
  if (knowledge < new Date(Date.now() - 60_000).toISOString()) notes.push('Industry norms are checked on values as they stand now; the rest of the profile is as known at the Known date.');

  const totals = coverageTotals(coverage);
  return { asOf, knowledge, compareTo, recordTypes: totals.recordTypes, attributes: totals.attributes, records, valuesRead, coverage, findings, notes };
}

/** Stores a profile: the run and its findings. Only the running profile job of the client may. */
export async function saveDataProfile(supabase: any, clientId: string, outcome: ProfileOutcome, job: { jobRunId: string; requestedBy?: string | null }) {
  const { data, error } = await supabase.rpc('dq_profile_save', {
    p_client_id: clientId,
    p_run: {
      asOf: outcome.asOf, knowledge: outcome.knowledge, compareTo: outcome.compareTo, requestedBy: job.requestedBy || null, jobRunId: job.jobRunId,
      recordTypes: outcome.recordTypes, attributes: outcome.attributes, records: outcome.records, valuesRead: outcome.valuesRead,
      coverage: outcome.coverage, notes: outcome.notes,
    },
    p_findings: outcome.findings,
  });
  if (error) throw error;
  return data as { runId: string; open: number; gone: number };
}

const listDataPatterns: ToolDefinition = {
  name: 'list_data_patterns',
  description:
    'What the latest data profile found in data no data quality rule measures, strongest first: values far outside their usual range, negative where values are not, off the usual format, a value seen only once that reads like a usual one, dates out of range, moves since the quarter before far larger than usual, a value that belongs to another kind of record (a fixed-rate security with a floating spread), missing where its kind has it, industry norms broken, and attributes with no rule that a compliance test, calculation or report reads. Each finding has its summary, the figures behind it, a candidate rule expression when one can be written, and example records. Also how many attributes of each record type a rule or a required flag measures. domainCode and attributeCode narrow it; status is OPEN (default), NORMAL (said to be normal for this data, with the reason), GONE or ALL. Says the As Of and Known dates the profile read at.',
  category: 'dq',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      domainCode: { type: 'string' },
      attributeCode: { type: 'string' },
      status: { type: 'string', enum: ['OPEN', 'NORMAL', 'GONE', 'ALL'] },
      first: { type: 'number', description: 'How many findings. Default 40, at most 120.' },
    },
  },
  execute: async (args, supabase) => {
    const state = await readPatterns(supabase, { status: typeof args.status === 'string' ? args.status : 'OPEN' });
    if (!state.available) return { note: 'Data profiles are not set up in this database yet.' };
    const type = typeof args.domainCode === 'string' && args.domainCode ? args.domainCode.toUpperCase() : null;
    const attribute = typeof args.attributeCode === 'string' && args.attributeCode ? args.attributeCode.toUpperCase() : null;
    const findings = state.findings.filter((finding) => (!type || finding.domainCode === type) && (!attribute || finding.attributeCode === attribute || finding.otherAttributeCode === attribute));
    return {
      profiledAs: state.run ? { asOf: state.run.asOf, knownAt: state.run.knowledge, comparedWith: state.run.compareTo, finishedAt: state.run.finishedAt } : null,
      nextProfile: state.job && ['QUEUED', 'RUNNING'].includes(state.job.status) ? state.job.status : null,
      coverage: (state.run?.coverage || []).filter((row) => !type || row.domainCode === type).map((row) => ({ type: row.domainCode, records: row.records, attributesWithData: row.attributes, measured: row.measured, unmeasured: row.unmeasured, unmeasuredMostRead: row.unmeasuredAttributes.slice(0, 8) })),
      total: findings.length,
      findings: findings.slice(0, Math.min(Number(args.first) || 40, 120)).map((finding) => ({
        key: finding.key,
        type: finding.domainCode,
        kind: kindWords(finding.kind),
        finding: finding.label,
        summary: finding.summary,
        records: finding.records,
        of: finding.population,
        strength: finding.strength,
        candidateRule: finding.expression,
        evidence: finding.evidence,
        status: finding.status,
        ...(finding.decidedReason ? { reason: finding.decidedReason } : {}),
        examples: finding.members.slice(0, 5),
      })),
    };
  },
};

const setDataPatternStatus: ToolDefinition = {
  name: 'set_data_pattern_status',
  description:
    'Decide a data pattern from list_data_patterns or a PATTERN group of a review plan: NORMAL when it is how this data really is (say why in plain words; it is not raised again unless it grows to more records), or OPEN to raise it again. Use it when the pattern needs neither a rule nor a fix. Needs data quality management in the client.',
  category: 'dq',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      key: { type: 'string', description: 'The finding key (list_data_patterns key), or a PATTERN group key from a review plan.' },
      status: { type: 'string', enum: ['NORMAL', 'OPEN'] },
      reason: { type: 'string', description: 'Why it is normal for this data, for a business reader.' },
    },
    required: ['key', 'status'],
  },
  review: async (args) => ({
    title: args.status === 'NORMAL' ? 'Mark a data pattern normal for this data' : 'Raise a data pattern again',
    items: [{ heading: String(args.key), facts: [{ label: 'Status', value: String(args.status) }, ...(args.reason ? [{ label: 'Why', value: String(args.reason) }] : [])] }],
  }),
  execute: async (args, supabase) => {
    const raw = String(args.key || '').toUpperCase();
    // A review plan's group key is PATTERN:<type>:<kind>:...; the finding's own is <kind>:<type>:...
    const parts = raw.split(':');
    const key = parts[0] === 'PATTERN' && parts.length > 2 ? [parts[2], parts[1], ...parts.slice(3)].join(':') : raw;
    const { data, error } = await supabase.rpc('dq_profile_set_status', { p_finding_key: key, p_status: args.status, p_reason: args.reason || null, p_client_id: null });
    if (error) throw error;
    return data;
  },
};

export function registerDqProfileTools(registry: ToolRegistry): void {
  registry.registerTool(listDataPatterns);
  registry.registerTool(setDataPatternStatus);
}
