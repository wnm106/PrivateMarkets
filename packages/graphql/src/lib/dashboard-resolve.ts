/**
 * Dashboard applicability: which dashboard in a family applies to one record.
 *
 * Reuses the surface-composition condition evaluator and its traced results so
 * dashboards and surfaces agree on what a rule means. An empty rule is the
 * family fallback: it qualifies every record at its priority. The lowest
 * qualification_priority among qualified dashboards wins; ties prefer a
 * client-owned dashboard, then dashboard_code.
 */
import {
  evaluateRules,
  type ApplicabilityRules,
  type FactValue,
} from './surface-composition/resolve';

export interface DashboardRuleRow {
  dashboard_code: string;
  dashboard_name: string;
  family_code?: string | null;
  client_id?: string | null;
  applicability_rules?: ApplicabilityRules | null;
  qualification_priority?: number | null;
  parameters?: unknown;
}

export interface DashboardCandidateResult {
  dashboardCode: string;
  dashboardName: string;
  familyCode: string | null;
  status: 'QUALIFIED' | 'NOT_QUALIFIED';
  ruleTrace: string;
  qualificationPriority: number;
}

export function dashboardRuleTrace(
  rules: ApplicabilityRules | null | undefined,
  facts: Record<string, FactValue>,
): { matched: boolean; trace: string } {
  const conditions = rules?.conditions ?? [];
  if (conditions.length === 0) {
    return { matched: true, trace: 'No applicability rule; available for every record as the family fallback.' };
  }
  const result = evaluateRules(rules, facts);
  return { matched: result.matched, trace: result.traces.join(' ') || 'Applicability rule did not match.' };
}

function compareCandidates(left: DashboardRuleRow, right: DashboardRuleRow): number {
  const priority = (left.qualification_priority ?? 100) - (right.qualification_priority ?? 100);
  if (priority !== 0) return priority;
  const owned = (left.client_id ? 0 : 1) - (right.client_id ? 0 : 1);
  if (owned !== 0) return owned;
  return left.dashboard_code.localeCompare(right.dashboard_code);
}

export function selectDashboardRule(
  rows: readonly DashboardRuleRow[],
  facts: Record<string, FactValue>,
): { selected: DashboardRuleRow | null; ruleTrace: string; candidates: DashboardCandidateResult[] } {
  const ordered = [...rows].sort(compareCandidates);
  const evaluated = ordered.map((row) => {
    const result = dashboardRuleTrace(row.applicability_rules, facts);
    return { row, result };
  });
  const candidates: DashboardCandidateResult[] = evaluated.map(({ row, result }) => ({
    dashboardCode: row.dashboard_code,
    dashboardName: row.dashboard_name,
    familyCode: row.family_code ?? null,
    status: result.matched ? 'QUALIFIED' : 'NOT_QUALIFIED',
    ruleTrace: result.trace,
    qualificationPriority: row.qualification_priority ?? 100,
  }));
  const winner = evaluated.find(({ result }) => result.matched) ?? null;
  return {
    selected: winner?.row ?? null,
    ruleTrace: winner ? `${winner.row.dashboard_name}: ${winner.result.trace}` : 'No dashboard in this family qualified for the record.',
    candidates,
  };
}

function factValue(value: unknown): string | number | boolean | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const bag = value as Record<string, unknown>;
    for (const key of ['value', 'value_numeric', 'value_boolean', 'value_date', 'value_timestamp']) {
      const inner = bag[key];
      if (inner == null || inner === '') continue;
      if (typeof inner === 'string' || typeof inner === 'number' || typeof inner === 'boolean') return inner;
    }
    return null;
  }
  return String(value);
}

/** Flatten entity attribute bags (from the read projection or temporal overlay) to fact values. */
export function factsFromAttributes(raw: unknown): Record<string, FactValue> {
  const out: Record<string, FactValue> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
    const flat = factValue(value);
    if (flat !== null) out[code] = flat;
  }
  return out;
}

/**
 * Give each parameter that names an attributeCode the record's value as its
 * default, so dashboard queries filter from the row's own attributes.
 */
export function applyRowParameters<T>(
  parameters: T,
  facts: Record<string, FactValue>,
): { parameters: T; bound: Array<{ name: string; attributeCode: string; value: FactValue }> } {
  if (!Array.isArray(parameters)) return { parameters, bound: [] };
  const bound: Array<{ name: string; attributeCode: string; value: FactValue }> = [];
  const next = parameters.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const item = raw as Record<string, unknown>;
    const attributeCode = typeof item.attributeCode === 'string' ? item.attributeCode.trim() : '';
    if (!attributeCode) return raw;
    const value = facts[attributeCode];
    if (value === undefined || value === null || value === '') return raw;
    const name: string = typeof item.name === 'string' ? item.name : attributeCode;
    bound.push({ name, attributeCode, value });
    return { ...item, default: value, fromRecord: true };
  });
  return { parameters: next as T, bound };
}
