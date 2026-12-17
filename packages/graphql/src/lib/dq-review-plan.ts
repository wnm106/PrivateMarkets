/**
 * What the data quality reviewer is asked to look at, in groups rather than
 * records. A group is the same failure on the same kind of record: one rule
 * failing on one entity type, or one required attribute missing on one type.
 * Groups are ranked by what fixing them is worth: how many records, how severe
 * the rule, and how much reads the attribute (compliance rules, calculations,
 * reports, identifiers). Pure: the resolver and the plan tool read the rows,
 * and both group and rank them here, the same way.
 */

type Row = Record<string, any>;

export type PlanGroupKind = 'RULE' | 'MISSING' | 'PATTERN';

/** What a data profile found, for a PATTERN group (docs/DATA_PATTERNS.md). */
export interface PlanPattern {
  /** The finding's own key: KIND:TYPE:ATTRIBUTE[...]. */
  key: string;
  kind: string;
  summary: string;
  /** A rule expression that would catch it, when one can be written today. */
  expression: string | null;
  evidence: Record<string, unknown>;
  otherAttributeCode: string | null;
  /** How many records the pattern was read on. */
  population: number;
  strength: number;
  /** Changes when the records or values involved change. */
  fingerprint: string;
  /** The finding's id: what a full pass remembers for the group, in place of its records. */
  findingId: string;
}

export interface PlanGroup {
  /** Stable across reads: RULE:<rule code>:<type>, MISSING:<attribute code>:<type>, or PATTERN:<finding key> (whose second part is the type). */
  key: string;
  kind: PlanGroupKind;
  domainCode: string | null;
  /** In words: "Cost Basis Not Negative" or "Position Currency missing". */
  label: string;
  ruleCode: string | null;
  ruleName: string | null;
  severity: string | null;
  attributeCode: string | null;
  attributeName: string | null;
  /** Records in the group. */
  records: number;
  /** Records the rule checks, or that require the attribute. */
  checked: number;
  /** The failing values most often seen, for a rule failure. A missing value has none. */
  values: Array<{ value: string; count: number }>;
  /** How many compliance rules, calculations, reports and identifiers read the attribute. */
  usedBy: number;
  /** What reads it, in words, at most a few. */
  readBy: string[];
  impact: number;
  /** Why it ranks where it does, in one line. */
  why: string;
  /** A PATTERN group's finding. */
  pattern?: PlanPattern;
}

const SEVERITY_WEIGHT: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
/** A required value that is missing weighs like a MEDIUM failure. */
const MISSING_WEIGHT = 2;

export function groupKey(kind: PlanGroupKind, code: string, domainCode: string | null | undefined): string {
  return `${kind}:${String(code || '').toUpperCase()}:${String(domainCode || 'ALL').toUpperCase()}`;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** What reads each attribute, from dq_attribute_usage's rows. */
export function usageByAttribute(rows: Row[] | null | undefined): Map<string, { usedBy: number; readBy: string[] }> {
  const out = new Map<string, { usedBy: number; readBy: string[] }>();
  for (const row of rows || []) {
    const code = text(row.attributeCode);
    if (!code) continue;
    const names = (list: unknown, key: string) => (Array.isArray(list) ? list.map((item: Row) => text(item?.[key])).filter((name): name is string => Boolean(name)) : []);
    const readBy = [
      ...names(row.compliance, 'ruleName').map((name) => `compliance rule ${name}`),
      ...names(row.calculations, 'attributeName').map((name) => `calculation ${name}`),
      ...names(row.narratives, 'name').map((name) => `report ${name}`),
      ...names(row.identifiers, 'name').map((name) => `identifier ${name}`),
    ];
    out.set(code.toUpperCase(), { usedBy: Number(row.usedBy) || readBy.length, readBy: readBy.slice(0, 4) });
  }
  return out;
}

function why(group: Omit<PlanGroup, 'impact' | 'why'>): string {
  const what = group.kind === 'RULE' ? `${plural(group.records, 'record')} fail, ${group.severity || 'unrated'}` : `${plural(group.records, 'record')} missing it`;
  const reads = group.usedBy > 0 ? `read by ${group.readBy.slice(0, 2).join(' and ') || plural(group.usedBy, 'rule or report', 'rules or reports')}` : 'nothing reads it yet';
  return `${what}; ${reads}`;
}

function finish(group: Omit<PlanGroup, 'impact' | 'why'>): PlanGroup {
  const weight = group.kind === 'RULE' ? SEVERITY_WEIGHT[String(group.severity || '').toUpperCase()] ?? 1 : MISSING_WEIGHT;
  return { ...group, impact: group.records * weight * (1 + Math.min(group.usedBy, 5)), why: why(group) };
}

export interface PlanFilter {
  /** Only these records count. */
  entityIds?: string[] | null;
  /** Only these rules. */
  ruleCodes?: string[] | null;
  /**
   * Missing required values under an entityIds filter. 'as-read' when the
   * dashboard was read for those records already (one record's page), or how
   * many of the records miss each attribute, by MISSING group key. Without it a
   * filter by record has no missing-value groups, since the availability rows
   * count the whole type.
   */
  missingWithin?: 'as-read' | ReadonlyMap<string, number> | null;
}

/**
 * The groups behind a data quality dashboard read: one per failing rule and
 * type, and one per required attribute missing on a type, ranked by impact.
 */
export function planGroups(dashboard: Row | null | undefined, usageRows: Row[] | null | undefined, filter: PlanFilter = {}): PlanGroup[] {
  const usage = usageByAttribute(usageRows);
  const only = filter.entityIds && filter.entityIds.length > 0 ? new Set(filter.entityIds.map(String)) : null;
  const rules = filter.ruleCodes && filter.ruleCodes.length > 0 ? new Set(filter.ruleCodes.map((code) => code.toUpperCase())) : null;
  const groups = new Map<string, Omit<PlanGroup, 'impact' | 'why'> & { counts: Map<string, number> }>();

  for (const rule of (Array.isArray(dashboard?.quality) ? dashboard!.quality : []) as Row[]) {
    const code = text(rule.ruleCode);
    if (!code || (rules && !rules.has(code.toUpperCase()))) continue;
    for (const entity of (Array.isArray(rule.failingEntities) ? rule.failingEntities : []) as Row[]) {
      if (only && !only.has(String(entity.id))) continue;
      const domainCode = text(entity.domainCode) ?? text(rule.domainCode);
      const key = groupKey('RULE', code, domainCode);
      const attributeCode = text(entity.attributeCode) ?? text(rule.attributeCode);
      let group = groups.get(key);
      if (!group) {
        const used = attributeCode ? usage.get(attributeCode.toUpperCase()) : undefined;
        group = {
          key, kind: 'RULE', domainCode, label: text(rule.ruleName) || code, ruleCode: code, ruleName: text(rule.ruleName), severity: text(rule.severity),
          attributeCode, attributeName: text(entity.attributeName) ?? text(rule.attributeName), records: 0, checked: Number(rule.entityCount) || 0,
          values: [], usedBy: used?.usedBy ?? 0, readBy: used?.readBy ?? [], counts: new Map(),
        };
        groups.set(key, group);
      }
      group.records += 1;
      const value = entity.actualValue === null || entity.actualValue === undefined || entity.actualValue === '' ? '(blank)' : String(entity.actualValue);
      group.counts.set(value, (group.counts.get(value) || 0) + 1);
    }
  }

  // A filter by rule is about rule failures. A filter by record keeps the missing values those records have, when the caller says how many.
  const within = only ? filter.missingWithin ?? null : 'as-read';
  if (!rules && within) {
    for (const row of (Array.isArray(dashboard?.availability) ? dashboard!.availability : []) as Row[]) {
      const code = text(row.attributeCode);
      const domainCode = text(row.domainCode);
      const counted = within === 'as-read' ? Number(row.missingCount) || 0 : within.get(groupKey('MISSING', code || '', domainCode)) ?? 0;
      const missing = Math.min(counted, Number(row.missingCount) || 0);
      if (!code || missing === 0) continue;
      const used = usage.get(code.toUpperCase());
      const name = text(row.attributeName) || code;
      groups.set(groupKey('MISSING', code, domainCode), {
        key: groupKey('MISSING', code, domainCode), kind: 'MISSING', domainCode, label: `${name} missing`, ruleCode: null, ruleName: null, severity: null,
        attributeCode: code, attributeName: name, records: missing, checked: Number(row.requiredCount) || 0, values: [],
        usedBy: used?.usedBy ?? 0, readBy: used?.readBy ?? [], counts: new Map(),
      });
    }
  }

  return [...groups.values()]
    .map(({ counts, ...group }) => finish({ ...group, values: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count })) }))
    .sort((a, b) => b.impact - a.impact || b.records - a.records || a.label.localeCompare(b.label));
}

/** A PATTERN group's key: the finding's key behind PATTERN. Its second part is the record type, as for the other kinds. */
export function patternGroupKey(findingKey: string): string {
  const [kind, domain, ...rest] = String(findingKey || '').toUpperCase().split(':');
  return ['PATTERN', domain || 'ALL', kind, ...rest].join(':');
}

/** The finding key a PATTERN group stands for. */
export function findingKeyOf(groupKey: string): string | null {
  const [kind, domain, findingKind, ...rest] = String(groupKey || '').toUpperCase().split(':');
  return kind === 'PATTERN' && findingKind ? [findingKind, domain, ...rest].join(':') : null;
}

/**
 * The open findings of the latest data profile as review groups, one per
 * finding: what looks wrong in data no rule measures. Ranked with the others by
 * records, how sure the pattern is (its strength, 0 to 100, weighs up to a
 * CRITICAL failure) and what reads the attribute. A filter by rule leaves them
 * out; a filter by record keeps the findings those records are in.
 */
export function patternGroups(findings: Row[] | null | undefined, usageRows: Row[] | null | undefined, filter: PlanFilter & { domainCode?: string | null } = {}): PlanGroup[] {
  if (filter.ruleCodes && filter.ruleCodes.length > 0) return [];
  const usage = usageByAttribute(usageRows);
  const only = filter.entityIds && filter.entityIds.length > 0 ? new Set(filter.entityIds.map(String)) : null;
  const type = text(filter.domainCode)?.toUpperCase() ?? null;
  const out: PlanGroup[] = [];
  for (const row of findings || []) {
    const key = text(row.key);
    const domainCode = text(row.domainCode)?.toUpperCase() ?? null;
    if (!key || !domainCode || (type && domainCode !== type)) continue;
    if (String(row.status || 'OPEN').toUpperCase() !== 'OPEN') continue;
    const members = (Array.isArray(row.members) ? row.members : []) as Row[];
    const inScope = only ? members.filter((member) => only.has(String(member.id))) : members;
    if (only && inScope.length === 0) continue;
    const attributeCode = text(row.attributeCode)?.toUpperCase() ?? null;
    const used = attributeCode ? usage.get(attributeCode) : undefined;
    const counts = new Map<string, number>();
    for (const member of inScope) {
      const value = member.value === null || member.value === undefined || member.value === '' ? '(blank)' : String(member.value);
      counts.set(value, (counts.get(value) || 0) + 1);
    }
    const records = only ? inScope.length : Number(row.records) || members.length;
    const strength = Math.max(0, Math.min(100, Number(row.strength) || 0));
    const usedBy = used?.usedBy ?? (Number((row.evidence as Row | undefined)?.usedBy) || 0);
    const label = text(row.label) || key;
    out.push({
      key: patternGroupKey(key),
      kind: 'PATTERN',
      domainCode,
      label,
      ruleCode: null,
      ruleName: null,
      severity: null,
      attributeCode,
      attributeName: null,
      // An unmeasured attribute's group is about the attribute, not its records: it weighs as one.
      records: String(row.kind).toUpperCase() === 'UNMEASURED' ? 1 : Math.max(1, records),
      checked: Number(row.population) || 0,
      values: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count })),
      usedBy,
      readBy: used?.readBy ?? [],
      impact: 0,
      why: '',
      pattern: {
        key: key.toUpperCase(),
        kind: String(row.kind || '').toUpperCase(),
        summary: text(row.summary) || label,
        expression: text(row.expression),
        evidence: (row.evidence && typeof row.evidence === 'object' ? row.evidence : {}) as Record<string, unknown>,
        otherAttributeCode: text(row.otherAttributeCode),
        population: Number(row.population) || 0,
        strength,
        fingerprint: String(row.fingerprint || ''),
        findingId: String(row.id || ''),
      },
    });
  }
  return out.map((group) => {
    const weight = (group.pattern!.strength / 100) * SEVERITY_WEIGHT.CRITICAL;
    const reads = group.usedBy > 0 ? `read by ${group.readBy.slice(0, 2).join(' and ') || plural(group.usedBy, 'rule or report', 'rules or reports')}` : 'nothing reads it yet';
    return {
      ...group,
      impact: Math.round(group.records * weight * (1 + Math.min(group.usedBy, 5)) * 100) / 100,
      why: `${group.pattern!.kind === 'UNMEASURED' ? 'no rule checks it' : `${plural(group.records, 'record')} look wrong, no rule checks it`}; ${reads}`,
    };
  });
}

/** Every group, rule failures, missing values and data patterns together, ranked by impact. */
export function rankGroups(groups: PlanGroup[]): PlanGroup[] {
  return [...groups].sort((a, b) => b.impact - a.impact || b.records - a.records || a.label.localeCompare(b.label));
}

/** The attributes whose usage ranks the groups, for one read of dq_attribute_usage. */
export function planAttributeCodes(dashboard: Row | null | undefined): string[] {
  const codes = new Set<string>();
  for (const rule of (Array.isArray(dashboard?.quality) ? dashboard!.quality : []) as Row[]) {
    if (!(Number(rule.failingCount) > 0)) continue;
    const code = text(rule.attributeCode);
    if (code) codes.add(code.toUpperCase());
  }
  for (const row of (Array.isArray(dashboard?.availability) ? dashboard!.availability : []) as Row[]) {
    const code = text(row.attributeCode);
    if (code && Number(row.missingCount) > 0) codes.add(code.toUpperCase());
  }
  return [...codes].slice(0, 40);
}

/** The attributes the open findings are about, for the usage read that ranks them. */
export function patternAttributeCodes(findings: Row[] | null | undefined): string[] {
  const codes = new Set<string>();
  for (const row of findings || []) {
    const code = text(row.attributeCode);
    if (code) codes.add(code.toUpperCase());
  }
  return [...codes].slice(0, 40);
}

/** How many groups a run takes by default: the ones worth most. */
export const DEFAULT_GROUPS = 5;
/** The most groups one run takes. */
export const MAX_GROUPS = 12;

/**
 * A rough cost for a run over these groups, in dollars, from what reviewer runs
 * cost: about 15 cents to start and about 10 cents a group, whatever its size.
 */
export function roughCost(groups: number): number {
  return groups <= 0 ? 0 : Math.round((0.15 + 0.1 * groups) * 100) / 100;
}

/**
 * A full pass: every group in scope, most valuable first, split into runs of
 * at most MAX_GROUPS so each run's agent can decide its groups in one session.
 */
export function passBatches(keys: readonly string[], size = MAX_GROUPS): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < keys.length; start += size) batches.push(keys.slice(start, start + size));
  return batches;
}

/** What a full pass over this many groups takes: runs, and a rough cost summed run by run. */
export function passCost(groups: number): { runs: number; cost: number } {
  const batches = passBatches(Array.from({ length: Math.max(0, groups) }, (_, index) => String(index)));
  return { runs: batches.length, cost: Math.round(batches.reduce((sum, batch) => sum + roughCost(batch.length), 0) * 100) / 100 };
}

/** The MISSING groups an availability read has, with the attribute and type each counts, for counting them within chosen records. */
export function missingGroupsOf(dashboard: Row | null | undefined): Array<{ key: string; attributeCode: string; domainCode: string | null }> {
  const out: Array<{ key: string; attributeCode: string; domainCode: string | null }> = [];
  for (const row of (Array.isArray(dashboard?.availability) ? dashboard!.availability : []) as Row[]) {
    const code = text(row.attributeCode);
    if (!code || !(Number(row.missingCount) > 0)) continue;
    out.push({ key: groupKey('MISSING', code, text(row.domainCode)), attributeCode: code, domainCode: text(row.domainCode) });
  }
  return out;
}

/** One record in a group, with what the reviewer would see failing. */
export interface GroupMember {
  id: string;
  /** The failing value, or null for a missing one. */
  value: string | null;
}

/**
 * A short fingerprint of a failing value, so the reviewer's memory can tell a
 * changed value from the one it saw without keeping the value itself.
 */
export function valueHash(value: string | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (text === '') return 'BLANK';
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}:${text.length}`;
}

/** What the reviewer has seen, by group key and record: dq_reviewer_seen's list. */
export function seenIndex(rows: Array<{ groupKey?: unknown; entityId?: unknown; valueHash?: unknown }> | null | undefined): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const row of rows || []) {
    const key = String(row.groupKey || '').toUpperCase();
    const id = String(row.entityId || '');
    if (!key || !id) continue;
    if (!out.has(key)) out.set(key, new Map());
    out.get(key)!.set(id, String(row.valueHash || ''));
  }
  return out;
}

export interface GroupDelta {
  key: string;
  /** Records new to the group, or whose value changed, since the reviewer last saw them. */
  records: GroupMember[];
  /** Records in the group now. */
  members: number;
}

/**
 * The delta of a full pass: per group, the records the reviewer has not seen
 * with their current value. A group whose records it has all seen as they are
 * is left out. With fresh, every record counts as new.
 */
export function passDelta(groups: Array<{ key: string; members: GroupMember[] }>, seen: Map<string, Map<string, string>>, fresh = false): GroupDelta[] {
  const out: GroupDelta[] = [];
  for (const group of groups) {
    const had = fresh ? undefined : seen.get(group.key.toUpperCase());
    const records = had ? group.members.filter((member) => had.get(member.id) !== valueHash(member.value)) : group.members;
    if (records.length > 0) out.push({ key: group.key, records, members: group.members.length });
  }
  return out;
}
