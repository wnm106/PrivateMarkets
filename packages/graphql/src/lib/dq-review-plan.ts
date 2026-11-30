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

export type PlanGroupKind = 'RULE' | 'MISSING';

export interface PlanGroup {
  /** Stable across reads: RULE:<rule code>:<type> or MISSING:<attribute code>:<type>. */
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

  // A filter by record or rule is about rule failures; missing values are grouped only for a type or the whole book.
  if (!only && !rules) {
    for (const row of (Array.isArray(dashboard?.availability) ? dashboard!.availability : []) as Row[]) {
      const code = text(row.attributeCode);
      const missing = Number(row.missingCount) || 0;
      if (!code || missing === 0) continue;
      const domainCode = text(row.domainCode);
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
