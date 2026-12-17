/**
 * What the Compliance page (/compliance) tells the assistant about each of its tabs,
 * open or not (docs/SURFACE_TABS.md): Results and Rules, for one entity type at a time. The page
 * publishes these from the data it draws, and read_surface builds them on the
 * server with the same queries and builders, so the story is the same with or
 * without the page open. No React here.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SurfaceTab } from './fund-surface-tabs';
import type { RunQuery } from './run-as-caller';
import { sumOf, type PaneField } from './pane-summary';
import {
  CATEGORY_LABEL,
  STATUS_ORDER,
  cushionOf,
  statusLabel,
  type DashboardResult,
  type RowStatus,
} from './compliance-dashboard';
import { solveCapacityLine } from './compliance-capacity';

export type ComplianceTabKey = 'results' | 'rules';

export const COMPLIANCE_TAB_INFO: Record<ComplianceTabKey, Omit<SurfaceTab, 'data'>> = {
  results: {
    label: 'Results',
    purpose: 'For one entity type, each entity\'s compliance tests and the limits it sets for them: every rule it is scored for, with the numerator, denominator, warning, limit, result, status and capacity — and, for a grouped rule, one row per group, so you can see where each entity stands, how much room it has, and what it is held to.',
    howToRead: 'One row per rule, entity and (for a grouped rule) per group, grouped by entity. In the grid a rule scored for several groups shows once: its line is its tightest group (worst status, then least capacity) with that group\'s own values, and its other groups are always listed under it. groupedRules counts each such rule\'s groups, breaches and warnings. Results are the newest score at the As Of and Knowledge dates. Warning is the soft limit and Limit the hard limit; a Maximum is breached above it and a Minimum below it. Every warning and limit is set on that entity for the rule; a rule has no limit of its own, and an entity with no limit for a rule is not scored on it ("Not used", listed only when all rules are shown). The Group column names the group (an issuer, a security, a sector). Only a rule that sets limits by rank shows each group\'s rank: rank 1 is the largest group for a Maximum and the smallest for a Minimum. Each group row\'s Warning and Limit are the limit that group is scored against: the one the entity set for that group or rank band, else the entity\'s own. A grouped rule shows its top 10 groups by default, in result order (largest first for a Maximum, smallest for a Minimum), with a control to show every group. limitFrom names the limit. groupLimits and rankBands are the limits a grouped rule sets for one group (an issuer, a sector) or for groups by rank. Capacity is how much more the numerator can grow, with the denominator unchanged, before the hard limit (the warning level when there is no hard limit), in the numerator\'s own amount; for a rule with no denominator it is the room left in the result\'s unit. Capacity is 0 at or past the limit and null for a Minimum, which adding to the numerator does not breach. A parent includes its children\'s positions when the rule consolidates.',
  },
  rules: {
    label: 'Rules',
    purpose: 'The rule book for one entity type: every compliance rule anchored on it, its category, result unit and whether it is active.',
  },
};

// ---------------------------------------------------------------------------
// Queries: the page runs these, and so does read_surface.
// ---------------------------------------------------------------------------

/** The newest result for each rule, entity, group and rank of one entity type, at the user's dates. */
export const COMPLIANCE_RESULTS_QUERY = `
  query ComplianceResults($asOfDate: Date, $knowledgeDate: DateTime, $domainCode: String) {
    complianceDashboard(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, domainCode: $domainCode) {
      asOfDate
      knowledgeDate
      results { id ruleId anchorEntityId anchorEntityCode anchorEntityName groupByValue rankPosition asOfDate knowledgeDate evaluatedAt stale numeratorValue denominatorValue computedValue limitDirection softLimitValue hardLimitValue status contributingCount }
    }
  }
`;

export const COMPLIANCE_RULE_BOOK_QUERY = `
  query ComplianceRuleBook {
    complianceRules {
      id ruleCode ruleName ruleCategory anchorDomainCode appliesToAll isActive description
      currentVersion { limitDirection softLimitValue hardLimitValue resultUnit versionNumber }
    }
  }
`;

export const COMPLIANCE_TARGET_BOARD_QUERY = `
  query ComplianceTargetBoard($domainCode: String) {
    complianceTargetBoard(domainCode: $domainCode) {
      types { domainCode domainName ruleCount targetedCount }
      domainCode
      entities { entityId entityCode entityName parentEntityId }
      entityCount
      entitiesCapped
      rules { id ruleCode ruleName ruleCategory resultUnit limitDirection groupByAttributeCode groupLabel limitMode consolidateDescendants isActive }
      thresholds { id ruleId entityId groupValue rankFrom rankTo limitDirection softLimitValue hardLimitValue applies notes }
      enrollments { ruleId entityIds }
    }
  }
`;

/**
 * The same results and board for some records only: a surface's Compliance tab, which shows this
 * panel filtered to its fund, the deal's funds or a client's sleeves (EntityCompliance).
 */
export const SCOPED_COMPLIANCE_RESULTS_QUERY = `
  query ScopedComplianceResults($asOfDate: Date, $knowledgeDate: DateTime, $domainCode: String, $entityIds: [ID!]) {
    complianceDashboard(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, domainCode: $domainCode, entityIds: $entityIds) {
      asOfDate
      knowledgeDate
      results { id ruleId anchorEntityId anchorEntityCode anchorEntityName groupByValue rankPosition asOfDate knowledgeDate evaluatedAt stale numeratorValue denominatorValue computedValue limitDirection softLimitValue hardLimitValue status contributingCount }
    }
  }
`;

export const SCOPED_COMPLIANCE_TARGET_BOARD_QUERY = `
  query ScopedComplianceTargetBoard($domainCode: String, $entityIds: [ID!], $includeDescendants: Boolean) {
    complianceTargetBoard(domainCode: $domainCode, entityIds: $entityIds, includeDescendants: $includeDescendants) {
      types { domainCode domainName ruleCount targetedCount }
      domainCode
      entities { entityId entityCode entityName parentEntityId }
      entityCount
      entitiesCapped
      rules { id ruleCode ruleName ruleCategory resultUnit limitDirection groupByAttributeCode groupLabel limitMode consolidateDescendants isActive }
      thresholds { id ruleId entityId groupValue rankFrom rankTo limitDirection softLimitValue hardLimitValue applies notes }
      enrollments { ruleId entityIds }
    }
  }
`;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface TestResult extends DashboardResult {
  numeratorValue?: number | null;
  denominatorValue?: number | null;
}

export interface ComplianceResults {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
  results: TestResult[];
}

export interface RuleBookRow {
  id: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  anchorDomainCode: string;
  appliesToAll: boolean;
  isActive: boolean;
  description: string;
  currentVersion?: {
    limitDirection: string;
    softLimitValue: number | null;
    hardLimitValue: number | null;
    resultUnit: string;
    versionNumber: number;
  } | null;
}

export interface TargetType {
  domainCode: string;
  domainName: string;
  ruleCount: number;
  targetedCount: number;
}

export interface TargetEntity {
  entityId: string;
  entityCode: string;
  entityName?: string | null;
  parentEntityId?: string | null;
}

export interface TargetRule {
  id: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  resultUnit?: string | null;
  limitDirection?: string | null;
  groupByAttributeCode?: string | null;
  /** What one group is called (Issuer, Sector). */
  groupLabel?: string | null;
  /** How limits are set on a record: UNIFORM (one limit), RANK (by rank band) or NAMED (by group). */
  limitMode?: 'UNIFORM' | 'RANK' | 'NAMED' | null;
  consolidateDescendants: boolean;
  isActive: boolean;
}

export interface Target {
  id: string;
  ruleId: string;
  entityId?: string | null;
  groupValue?: string | null;
  rankFrom?: number | null;
  rankTo?: number | null;
  limitDirection?: string | null;
  softLimitValue?: number | null;
  hardLimitValue?: number | null;
  applies: boolean;
  notes?: string | null;
}

export interface TargetBoard {
  types: TargetType[];
  domainCode: string | null;
  entities: TargetEntity[];
  entityCount: number;
  entitiesCapped: boolean;
  rules: TargetRule[];
  thresholds: Target[];
  /** The entities each rule is scored for today, from compliance.deal_score_plans. */
  enrollments: Array<{ ruleId: string; entityIds: string[] }>;
}

// ---------------------------------------------------------------------------
// Limits: whether an entity is scored for a rule, and words for its limits.
// ---------------------------------------------------------------------------

/** Whether an entity is scored for a rule. Decided by the database, not here. */
export function entityUsesRule(board: Pick<TargetBoard, 'enrollments'>, ruleId: string, entityId: string): boolean {
  return board.enrollments.some((item) => item.ruleId === ruleId && item.entityIds.includes(entityId));
}

export function rankLabel(row: Pick<Target, 'rankFrom' | 'rankTo'>) {
  if (row.rankFrom == null) return 'Every rank';
  if (row.rankTo == null) return `Rank ${row.rankFrom} and after`;
  if (row.rankFrom === row.rankTo) return `Rank ${row.rankFrom}`;
  return `Ranks ${row.rankFrom}–${row.rankTo}`;
}

export function directionWord(direction?: string | null) {
  return direction === 'MIN' ? 'Minimum' : 'Maximum';
}

export function unitWord(unit?: string | null) {
  if (unit === 'PERCENTAGE') return 'Percentage';
  if (unit === 'CURRENCY') return 'Currency';
  if (unit === 'COUNT') return 'Count';
  if (unit === 'RATIO') return 'Ratio';
  return 'Value';
}

// ---------------------------------------------------------------------------
// The Results grid: one derivation for the grid and its story.
// ---------------------------------------------------------------------------

export type TestStatus = RowStatus | 'NOT_USED';

export interface TestRow {
  key: string;
  entityId: string;
  entityName: string;
  ruleId: string;
  ruleCode: string;
  ruleName: string;
  ruleCategory: string;
  resultUnit: string | null;
  applied: boolean;
  direction: 'MAX' | 'MIN';
  /** The entity's own target row (no group, no rank), when it has one. */
  targetId: string | null;
  /** The limits a grouped rule sets for one group, and for groups by rank, on this entity. */
  groupTargets: Target[];
  rankTargets: Target[];
  /** Whether the rule is measured by group (an issuer, a sector). */
  grouped: boolean;
  /** True when this row is one of several group or rank rows of a grouped rule. */
  expanded: boolean;
  /** How the rule's limits are set: one limit (UNIFORM), by rank band (RANK) or by group (NAMED). */
  limitMode: 'UNIFORM' | 'RANK' | 'NAMED';
  /** The entity's own warning and limit, as typed. Null means blank. */
  soft: number | null;
  hard: number | null;
  /** The warning and limit the binding result was scored against. */
  scoredSoft: number | null;
  scoredHard: number | null;
  /**
   * Which of the entity's targets the result was scored against (compliance.resolve_threshold reads
   * nothing else): its own target for the rule, or the one it set for the binding group or rank band.
   */
  limitSource: LimitSource | null;
  /** That source in words, for the cell's tooltip and the assistant. */
  limitSourceText: string | null;
  /** The result this row is drawn from: the binding group for a collapsed rule, one group or rank for an expanded one. */
  resultId: string | null;
  group: string | null;
  groupLabel: string | null;
  groups: number;
  /** The group's rank (rank 1 is the largest group for a Maximum, the smallest for a Minimum). */
  rank: number | null;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  status: TestStatus;
  cushion: number | null;
  /** How much more the numerator can grow, with the denominator unchanged, before the limit. */
  capacity: number | null;
  asOfDate: string | null;
}

const TEST_ORDER: Record<TestStatus, number> = { ...STATUS_ORDER, NOT_USED: 6 };

function asTestStatus(status: string): RowStatus {
  return (status in STATUS_ORDER ? status : 'ERROR') as RowStatus;
}

/** Room before the limit, from the shared capacity solver with one unit added to the numerator only. */
export function testCapacity(row: Pick<TestRow, 'direction' | 'resultUnit' | 'numerator' | 'denominator' | 'value' | 'status'>, limit: number | null): number | null {
  if (limit == null || row.value == null) return null;
  const ratio = row.denominator != null;
  // With no denominator, room is only meaningful for an amount or a count.
  if (!ratio && row.resultUnit !== 'CURRENCY' && row.resultUnit !== 'COUNT') return null;
  const solved = solveCapacityLine({
    direction: row.direction,
    limit,
    resultUnit: row.resultUnit,
    shape: ratio ? 'ratio' : 'sum',
    probePar: 1,
    baseNum: ratio ? row.numerator : row.value,
    baseDen: row.denominator,
    baseValue: row.value,
    baseStatus: row.status,
    probeNum: null,
    probeDen: null,
    probeValue: null,
    probeStatus: null,
    numeratorSlope: 1,
    denominatorSlope: 0,
  });
  return solved.impact === 'worsens' ? solved.capacityPar : null;
}

/**
 * Every test of the type: one row per entity and rule. 'active' lists the rules each
 * entity is scored for; 'all' adds every other rule of the type for the entities that
 * have a target or a result.
 */
export type LimitSource = 'TARGET' | 'GROUP' | 'EARLIER';

/**
 * Which of the entity's targets a test was scored against, and the words for it. Every limit is a
 * target set on the entity; a rule has none of its own.
 */
export function limitSourceOf(
  own: { soft: number | null; hard: number | null },
  scored: { soft: number | null; hard: number | null },
  entityName: string,
  group: string | null,
): { limitSource: LimitSource | null; limitSourceText: string | null } {
  if (own.soft != null || own.hard != null) return { limitSource: 'TARGET', limitSourceText: `${entityName}'s target for this rule.` };
  if (scored.soft == null && scored.hard == null) return { limitSource: null, limitSourceText: null };
  if (group) return { limitSource: 'GROUP', limitSourceText: `${entityName}'s target for ${group}, set with its group and rank-band limits in the test's working.` };
  return { limitSource: 'EARLIER', limitSourceText: `The limit this result was scored against. ${entityName} has no target for the rule now; type one to set it.` };
}

export function testRows(board: TargetBoard, results: TestResult[], mode: 'active' | 'all'): TestRow[] {
  const ruleIds = new Set(board.rules.map((rule) => rule.id));
  const byEntityRule = new Map<string, TestResult[]>();
  for (const result of results) {
    if (!ruleIds.has(result.ruleId)) continue;
    const key = `${result.anchorEntityId}|${result.ruleId}`;
    const list = byEntityRule.get(key) || [];
    list.push(result);
    byEntityRule.set(key, list);
  }
  const names = new Map(board.entities.map((item) => [item.entityId, item.entityName || item.entityCode]));
  for (const result of results) {
    if (!names.has(result.anchorEntityId)) names.set(result.anchorEntityId, result.anchorEntityName || result.anchorEntityCode || 'Unnamed');
  }
  const applied = new Set<string>();
  for (const enrollment of board.enrollments) for (const id of enrollment.entityIds) applied.add(`${id}|${enrollment.ruleId}`);
  const entityIds = new Set<string>();
  for (const key of applied) entityIds.add(key.split('|')[0]);
  for (const key of byEntityRule.keys()) entityIds.add(key.split('|')[0]);
  for (const row of board.thresholds) if (row.entityId && names.has(row.entityId)) entityIds.add(row.entityId);

  const rows: TestRow[] = [];
  for (const entityId of entityIds) {
    for (const rule of board.rules) {
      const key = `${entityId}|${rule.id}`;
      const isApplied = applied.has(key);
      const own = byEntityRule.get(key) || [];
      if (mode === 'active' && !isApplied) continue;
      const mine = board.thresholds.filter((item) => item.ruleId === rule.id && item.entityId === entityId);
      const target = mine.find((item) => !item.groupValue && item.rankFrom == null) || null;
      const groupTargets = mine.filter((item) => item.groupValue);
      const rankTargets = mine.filter((item) => !item.groupValue && item.rankFrom != null);
      const grouped = Boolean(rule.groupByAttributeCode);
      const entityName = names.get(entityId) || 'Unnamed';
      const ownSoft = target?.softLimitValue ?? null;
      const ownHard = target?.hardLimitValue ?? null;
      const ruleDirection = (target?.limitDirection || rule.limitDirection) === 'MIN' ? 'MIN' as const : 'MAX' as const;
      const limitMode: 'UNIFORM' | 'RANK' | 'NAMED' = rule.limitMode === 'RANK' || rule.limitMode === 'NAMED' ? rule.limitMode : 'UNIFORM';

      const base = {
        entityId,
        entityName,
        ruleId: rule.id,
        ruleCode: rule.ruleCode,
        ruleName: rule.ruleName,
        ruleCategory: rule.ruleCategory,
        resultUnit: rule.resultUnit || null,
        applied: isApplied,
        targetId: target?.id ?? null,
        groupTargets,
        rankTargets,
        grouped,
        limitMode,
        soft: ownSoft,
        hard: ownHard,
      };

      if (!own.length) {
        const status: TestStatus = !isApplied ? 'NOT_USED' : 'NOT_SCORED';
        rows.push({
          ...base,
          key,
          direction: ruleDirection,
          scoredSoft: null,
          scoredHard: null,
          limitSource: null,
          limitSourceText: null,
          resultId: null,
          group: null,
          groupLabel: grouped ? rule.groupLabel || 'Group' : null,
          rank: null,
          expanded: false,
          groups: 0,
          numerator: null,
          denominator: null,
          value: null,
          status,
          cushion: null,
          capacity: null,
          asOfDate: null,
        });
        continue;
      }

      const scored = own.map((result) => {
        const status = asTestStatus(result.status);
        const measured = status === 'NO_DATA' || status === 'ERROR' ? null : result.computedValue ?? null;
        const direction = (result.limitDirection || ruleDirection) === 'MIN' ? 'MIN' as const : 'MAX' as const;
        return { result, status, measured, direction, ...cushionOf(measured, direction, result.softLimitValue, result.hardLimitValue) };
      });

      // A grouped rule shows one row per group, each with its own limit; a rule that is not
      // grouped shows one row for its single result.
      const expand = grouped;

      const emit = (item: (typeof scored)[number]) => {
        const result = item.result;
        const scoredSoft = result.softLimitValue ?? null;
        const scoredHard = result.hardLimitValue ?? null;
        rows.push({
          ...base,
          ...limitSourceOf({ soft: ownSoft, hard: ownHard }, { soft: scoredSoft, hard: scoredHard }, entityName, result.groupByValue || null),
          key: expand ? result.id : key,
          direction: item.direction,
          scoredSoft,
          scoredHard,
          resultId: result.id,
          group: result.groupByValue || null,
          groupLabel: grouped ? rule.groupLabel || 'Group' : null,
          rank: result.rankPosition ?? null,
          expanded: expand,
          groups: own.length,
          numerator: result.numeratorValue ?? null,
          denominator: result.denominatorValue ?? null,
          value: item.measured,
          status: item.status,
          cushion: item.cushion,
          capacity: testCapacity({ direction: item.direction, resultUnit: rule.resultUnit || null, numerator: result.numeratorValue ?? null, denominator: result.denominatorValue ?? null, value: item.measured, status: item.status }, scoredHard ?? scoredSoft),
          asOfDate: result.asOfDate ?? null,
        });
      };

      if (expand) {
        const ordered = scored.slice().sort((a, b) => ((a.result.rankPosition ?? 0) - (b.result.rankPosition ?? 0)));
        for (const item of ordered) emit(item);
      } else {
        const binding = scored.slice().sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || ((a.cushionPct ?? Infinity) - (b.cushionPct ?? Infinity)))[0] || null;
        if (binding) emit(binding);
      }
    }
  }
  return rows.sort((a, b) => a.entityName.localeCompare(b.entityName)
    || (TEST_ORDER[a.status] - TEST_ORDER[b.status])
    || a.ruleName.localeCompare(b.ruleName)
    || ((a.rank ?? 0) - (b.rank ?? 0))
    || (a.group || '').localeCompare(b.group || ''));
}

/** How many groups a grouped rule shows by default, in result order, before the reader expands to all. */
export const GROUP_CAP = 10;

/** Drops grouped results past GROUP_CAP, leaving every non-grouped rule intact. */
export function capGroupRows(rows: TestRow[], cap: number | null): TestRow[] {
  if (cap == null) return rows;
  return rows.filter((row) => !row.expanded || row.rank == null || row.rank <= cap);
}

/** What a grouped rule's own line sums up from the group lines under it. */
export interface RuleRollup {
  /** Groups the rule scored for the entity, and how many are listed (Top 10 or All). */
  groups: number;
  shown: number;
  hardBreaches: number;
  warnings: number;
  /** The group the rule line reads from: the worst status, then the least capacity. */
  tightestGroup: string | null;
}

/**
 * One line of the Results grid. A rule scored for one result is a 'test' line. A rule scored for
 * several groups is a 'rule' line (the rule once, on its tightest group's own values) with a 'group'
 * line for each group under it, so the groups read as one rule.
 */
export type TestLine = TestRow & { tier: 'test' | 'rule' | 'group'; parentKey: string | null; rollup: RuleRollup | null };

const capacityOrder = (value: number | null) => (value == null ? Infinity : value);

/**
 * The Results grid's lines, in the order it shows them: entities by name; in each, its rules by
 * worst status then name, each grouped rule's groups under it by rank. Rows are testRows output,
 * already capped to the groups shown.
 */
export function testLines(rows: TestRow[]): TestLine[] {
  const sets = new Map<string, TestRow[]>();
  for (const row of rows) {
    if (!row.expanded) continue;
    const key = `${row.entityId}|${row.ruleId}`;
    const list = sets.get(key) || [];
    list.push(row);
    sets.set(key, list);
  }
  type Unit = { entityName: string; ruleName: string; status: TestStatus; lines: TestLine[] };
  const units: Unit[] = [];
  const done = new Set<string>();
  for (const row of rows) {
    if (!row.expanded) {
      units.push({ entityName: row.entityName, ruleName: row.ruleName, status: row.status, lines: [{ ...row, tier: 'test', parentKey: null, rollup: null }] });
      continue;
    }
    const key = `${row.entityId}|${row.ruleId}`;
    if (done.has(key)) continue;
    done.add(key);
    const set = (sets.get(key) || []).slice().sort((a, b) => ((a.rank ?? 0) - (b.rank ?? 0)) || (a.group || '').localeCompare(b.group || ''));
    if (set.length === 1 && set[0].groups <= 1) {
      units.push({ entityName: row.entityName, ruleName: row.ruleName, status: set[0].status, lines: [{ ...set[0], tier: 'test', parentKey: null, rollup: null }] });
      continue;
    }
    const tightest = set.slice().sort((a, b) => (TEST_ORDER[a.status] - TEST_ORDER[b.status]) || (capacityOrder(a.capacity) - capacityOrder(b.capacity)))[0];
    const rollup: RuleRollup = {
      groups: tightest.groups,
      shown: set.length,
      hardBreaches: set.filter((item) => item.status === 'HARD_BREACH').length,
      warnings: set.filter((item) => item.status === 'SOFT_BREACH').length,
      tightestGroup: tightest.group,
    };
    // The rule's line is its tightest group, as that group reads; the other groups follow it.
    const head: TestLine = { ...tightest, key, tier: 'rule', parentKey: null, rollup };
    const rest = set.filter((item) => item !== tightest).sort((a, b) => (TEST_ORDER[a.status] - TEST_ORDER[b.status])
      || ((a.rank ?? 0) - (b.rank ?? 0)) || (a.group || '').localeCompare(b.group || ''));
    units.push({
      entityName: row.entityName,
      ruleName: row.ruleName,
      status: tightest.status,
      lines: [head, ...rest.map((item) => ({ ...item, tier: 'group' as const, parentKey: key, rollup: null }))],
    });
  }
  units.sort((a, b) => a.entityName.localeCompare(b.entityName)
    || (TEST_ORDER[a.status] - TEST_ORDER[b.status])
    || a.ruleName.localeCompare(b.ruleName));
  return units.flatMap((unit) => unit.lines);
}

export function testStatusLabel(row: Pick<TestRow, 'status' | 'direction'>) {
  return row.status === 'NOT_USED' ? 'Not used' : statusLabel(row.status, row.direction);
}

/**
 * What the Results tab tells: each entity's tests at the user's dates, breaches first, with the
 * limits each sets. Read on a record (read_surface), that record's tests come first.
 */
export function resultsTabData(board: TargetBoard, data: ComplianceResults, entityId: string | null = null, cap = 120, groupCap: number | null = GROUP_CAP) {
  const rows = capGroupRows(testRows(board, data.results, 'active'), groupCap);
  const type = board.types.find((item) => item.domainCode === board.domainCode) || null;
  const entities = new Map<string, { entity: string; tests: number; hardBreaches: number; warnings: number; notScored: number }>();
  for (const row of rows) {
    const entry = entities.get(row.entityId) || { entity: row.entityName, tests: 0, hardBreaches: 0, warnings: 0, notScored: 0 };
    entry.tests += 1;
    if (row.status === 'HARD_BREACH') entry.hardBreaches += 1;
    if (row.status === 'SOFT_BREACH') entry.warnings += 1;
    if (row.status === 'NOT_SCORED') entry.notScored += 1;
    entities.set(row.entityId, entry);
  }
  const ordered = rows.slice().sort((a, b) => (Number(b.entityId === entityId) - Number(a.entityId === entityId))
    || (TEST_ORDER[a.status] - TEST_ORDER[b.status]) || a.entityName.localeCompare(b.entityName));
  const record = entityId ? board.entities.find((item) => item.entityId === entityId) || null : null;
  return {
    entityType: type?.domainName || null,
    record: record ? record.entityName || record.entityCode : null,
    asOfDate: data.asOfDate || null,
    knowledgeDate: data.knowledgeDate || null,
    entities: [...entities.values()].sort((a, b) => (b.hardBreaches - a.hardBreaches) || (b.warnings - a.warnings) || a.entity.localeCompare(b.entity)),
    tests: ordered.slice(0, cap).map((row) => ({
      entity: row.entityName,
      rule: row.ruleName,
      status: testStatusLabel(row),
      group: row.group ? `${row.groupLabel || 'Group'}: ${row.group}` : null,
      rank: row.limitMode === 'RANK' ? row.rank : undefined,
      groups: row.groups > 1 ? row.groups : undefined,
      unit: row.resultUnit,
      limit: row.direction === 'MIN' ? 'Minimum' : 'Maximum',
      warning: round(row.limitMode !== 'UNIFORM' ? row.scoredSoft : (row.soft ?? row.scoredSoft)),
      target: round(row.limitMode !== 'UNIFORM' ? row.scoredHard : (row.hard ?? row.scoredHard)),
      limitFrom: row.limitSourceText || undefined,
      groupLimits: row.groupTargets.length ? row.groupTargets.slice(0, 20).map((item) => ({ group: item.groupValue, ...limitOf(item) })) : undefined,
      rankBands: row.rankTargets.length ? row.rankTargets.map((item) => ({ ranks: rankLabel(item), ...limitOf(item) })) : undefined,
      numerator: round(row.numerator, 2),
      denominator: round(row.denominator, 2),
      result: round(row.value),
      capacity: round(row.capacity, 2),
      asOfDate: row.asOfDate,
    })),
    // A rule scored for several groups, as the grid shows it once above its groups.
    groupedRules: testLines(rows).filter((line) => line.tier === 'rule' && line.rollup).slice(0, cap).map((line) => ({
      entity: line.entityName,
      rule: line.ruleName,
      status: testStatusLabel(line),
      groups: line.rollup!.groups,
      groupsShown: line.rollup!.shown,
      hardBreaches: line.rollup!.hardBreaches,
      warnings: line.rollup!.warnings,
      tightestGroup: line.rollup!.tightestGroup,
      result: round(line.value),
      capacity: round(line.capacity, 2),
    })),
    testsShown: Math.min(ordered.length, cap),
    testsTotal: ordered.length,
  };
}

function round(value: number | null | undefined, digits = 4) {
  if (value == null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function limitOf(row: Target | null) {
  if (!row) return null;
  return { limit: directionWord(row.limitDirection), soft: round(row.softLimitValue), hard: round(row.hardLimitValue) };
}

/** What the Rules tab tells: the rule book, capped. */
export function rulesTabData(rules: RuleBookRow[], cap = 120) {
  return {
    ruleCount: rules.length,
    activeCount: rules.filter((rule) => rule.isActive).length,
    rules: rules.slice(0, cap).map((rule) => ({
      rule: rule.ruleName,
      code: rule.ruleCode,
      category: CATEGORY_LABEL[rule.ruleCategory] || rule.ruleCategory,
      anchor: plainCode(rule.anchorDomainCode),
      result: rule.currentVersion ? unitWord(rule.currentVersion.resultUnit) : 'No version',
      active: rule.isActive,
    })),
  };
}

export function plainCode(code?: string | null) {
  if (!code) return '—';
  return code.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** Every tab, published before its data has loaded too (data: null until then). */
export function complianceTabs(input: {
  /** The results of the board's entity type. */
  results: ComplianceResults | null;
  rules: RuleBookRow[] | null;
  board: TargetBoard | null;
  /** The record read_surface is on, whose tests come first; null on the page. */
  entityId?: string | null;
}): Record<ComplianceTabKey, SurfaceTab> {
  const { results, rules, board, entityId = null } = input;
  const type = board?.domainCode ?? null;
  return {
    results: { ...COMPLIANCE_TAB_INFO.results, data: board && results ? resultsTabData(board, results, entityId) : null },
    rules: { ...COMPLIANCE_TAB_INFO.rules, data: rules && type ? rulesTabData(rules.filter((rule) => rule.anchorDomainCode === type)) : null },
  };
}

/**
 * What the assistant opens with on the Compliance page: the counts the Results tab shows and
 * questions about them, from the Results tab's own data (resultsTabData).
 */
export function complianceAssist(data: ReturnType<typeof resultsTabData> | null): { summary: string; suggestions: string[] } | null {
  if (!data) return null;
  const breaches = data.entities.reduce((sum, item) => sum + item.hardBreaches, 0);
  const warnings = data.entities.reduce((sum, item) => sum + item.warnings, 0);
  const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const date = data.asOfDate ? new Date(`${data.asOfDate}T00:00:00`).toLocaleDateString('en-US') : null;
  const summary = `I can see the results on this page: ${count(data.entities.length, 'entity', 'entities')}, ${count(breaches, 'breach', 'breaches')} and ${count(warnings, 'warning', 'warnings')}${date ? ` as of ${date}` : ''}.`;
  const warning = data.tests.find((test) => test.status === 'Warning');
  const suggestions = [
    breaches ? `Explain the ${count(breaches, 'breach', 'breaches')} by rule` : null,
    'Which tests are closest to their limit?',
    warning ? `Why is ${warning.entity} in warning on ${warning.rule.toLowerCase()}?` : null,
    'What changed since the last run?',
  ].filter((item): item is string => !!item);
  return { summary, suggestions };
}

// ---------------------------------------------------------------------------
// Off the page (read_surface)
// ---------------------------------------------------------------------------

/** Compliance shows a record that has a target of its own on an active rule. Standalone: no surface rule opens it. */
export async function coversCompliance(supabase: SupabaseClient, entityId: string): Promise<boolean> {
  const { data, error } = await supabase
    .schema('compliance')
    .from('rule_thresholds')
    .select('id')
    .eq('entity_id', entityId)
    .eq('valid_to', '9999-12-31')
    .limit(1);
  return !error && (data || []).length > 0;
}

/**
 * Every tab of the Compliance page with this record's entity type chosen, the record's tests
 * first. The page's own queries and builders, at the caller's dates.
 */
export async function readComplianceTabs(supabase: SupabaseClient, entityId: string, run: RunQuery, asOfDate?: string | null, knowledgeDate?: string | null): Promise<Record<string, SurfaceTab>> {
  // The record's type is the anchor type of the rules it has targets on (coversCompliance requires one).
  const compliance = supabase.schema('compliance');
  const { data: own } = await compliance.from('rule_thresholds').select('rule_id').eq('entity_id', entityId).eq('valid_to', '9999-12-31').limit(20);
  const ruleIds = [...new Set((own || []).map((row: { rule_id: string }) => row.rule_id))];
  const { data: anchors } = ruleIds.length
    ? await compliance.from('rules').select('anchor_domain_code').in('id', ruleIds).limit(1)
    : { data: [] as Array<{ anchor_domain_code: string }> };
  const domainCode = (anchors as Array<{ anchor_domain_code: string }> | null)?.[0]?.anchor_domain_code ?? null;
  const [dashboard, book, targets] = await Promise.all([
    run<{ complianceDashboard: ComplianceResults }>(COMPLIANCE_RESULTS_QUERY, { asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null, domainCode }),
    run<{ complianceRules: RuleBookRow[] }>(COMPLIANCE_RULE_BOOK_QUERY, {}),
    run<{ complianceTargetBoard: TargetBoard }>(COMPLIANCE_TARGET_BOARD_QUERY, { domainCode }),
  ]);
  for (const result of [dashboard, book, targets]) if (result.error) throw new Error(result.error.message);
  return complianceTabs({
    results: dashboard.data?.complianceDashboard ?? null,
    rules: book.data?.complianceRules ?? null,
    board: targets.data?.complianceTargetBoard ?? null,
    entityId,
  });
}

// ---------------------------------------------------------------------------
// A surface's Compliance tab: this Results panel for its own records
// ---------------------------------------------------------------------------

/** What a surface's Compliance tab is, for the assistant. */
export const ENTITY_COMPLIANCE_TAB_INFO: Omit<SurfaceTab, 'data'> = {
  label: 'Compliance',
  purpose: 'The Compliance page\'s Results for the records this page is about (a fund and its sleeves, the funds a deal is offered to, a client\'s sleeves): every rule each is scored for, with the numerator, denominator, warning, limit, result, status and capacity.',
  howToRead: `${COMPLIANCE_TAB_INFO.results.howToRead} scope names the records shown. When proForma is set the results are the deal's pre-trade score: each fund's book with the deal's saved allocation in (nothingSaved: the funds it is offered to, on their books as they stand, without the deal).`,
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The Compliance tab's pane summary (pane-summary.ts), from entityComplianceTab's data: the
 * standing in one line, the breaches and warnings across every record tested, and the dates.
 * Totals come from entities, which counts every test, not the first 120 listed.
 */
export const ENTITY_COMPLIANCE_PANE: readonly PaneField[] = [
  {
    label: 'Status',
    value: (data) => {
      const hard = sumOf(data.entities, 'hardBreaches') ?? 0;
      const soft = sumOf(data.entities, 'warnings') ?? 0;
      if (hard) return plural(hard, 'hard breach', 'hard breaches');
      if (soft) return plural(soft, 'warning', 'warnings');
      return Number(data.testsTotal) > 0 ? 'Within every limit' : null;
    },
  },
  { label: 'Hard breaches', value: (data) => sumOf(data.entities, 'hardBreaches'), format: 'number' },
  { label: 'Warnings', value: (data) => sumOf(data.entities, 'warnings'), format: 'number' },
  { label: 'Not scored', value: (data) => sumOf(data.entities, 'notScored') || null, format: 'number' },
  { label: 'Tests', path: 'testsTotal', format: 'number' },
  { label: 'Funds tested', value: (data) => (Array.isArray(data.entities) ? data.entities.length : null), format: 'number' },
  { label: 'With this deal', value: (data) => (data.proForma ? (data.nothingSaved ? 'No, nothing saved yet' : 'Yes, the saved allocation') : null) },
  { label: 'Results as of', path: 'asOfDate', format: 'date' },
];

/**
 * A scored result set someone else supplied (the deal's pre-trade score): the board's rules plus any
 * rule the score used that the board lacks, and each scored record counted as enrolled in that rule.
 */
export function boardWithScore(board: TargetBoard, results: TestResult[], scoreRules: Array<Pick<TargetRule, 'id' | 'ruleCode' | 'ruleName' | 'ruleCategory'> & Partial<TargetRule>> = []): TargetBoard {
  const ruleIds = new Set(board.rules.map((rule) => rule.id));
  const extraRules: TargetRule[] = scoreRules
    .filter((rule) => !ruleIds.has(rule.id) && results.some((result) => result.ruleId === rule.id))
    .map((rule) => ({
      id: rule.id,
      ruleCode: rule.ruleCode,
      ruleName: rule.ruleName,
      ruleCategory: rule.ruleCategory,
      resultUnit: rule.resultUnit ?? null,
      limitDirection: rule.limitDirection ?? null,
      groupByAttributeCode: rule.groupByAttributeCode ?? null,
      groupLabel: rule.groupLabel ?? null,
      limitMode: rule.limitMode ?? 'UNIFORM',
      consolidateDescendants: Boolean(rule.consolidateDescendants),
      isActive: rule.isActive ?? true,
    }));
  const scored = new Map<string, Set<string>>();
  for (const item of board.enrollments) scored.set(item.ruleId, new Set(item.entityIds));
  for (const result of results) {
    const set = scored.get(result.ruleId) || new Set<string>();
    set.add(result.anchorEntityId);
    scored.set(result.ruleId, set);
  }
  const known = new Set(board.entities.map((item) => item.entityId));
  const extraEntities = results
    .filter((result) => !known.has(result.anchorEntityId) && (known.add(result.anchorEntityId), true))
    .map((result) => ({ entityId: result.anchorEntityId, entityCode: result.anchorEntityCode || '', entityName: result.anchorEntityName || null, parentEntityId: null }));
  return {
    ...board,
    entities: [...board.entities, ...extraEntities],
    rules: [...board.rules, ...extraRules],
    enrollments: [...scored.entries()].map(([ruleId, ids]) => ({ ruleId, entityIds: [...ids] })),
  };
}

/**
 * The board narrowed to some rules, for a tab that shows one family of a record's rules (a
 * facility's concentration limits). Null or undefined leaves every rule in.
 */
export function boardForRules(board: TargetBoard, ruleIds: readonly string[] | null | undefined): TargetBoard {
  if (!ruleIds) return board;
  const keep = new Set(ruleIds);
  return {
    ...board,
    rules: board.rules.filter((rule) => keep.has(rule.id)),
    thresholds: board.thresholds.filter((target) => keep.has(target.ruleId)),
    enrollments: board.enrollments.filter((item) => keep.has(item.ruleId)),
  };
}

/** The results of those rules only, as boardForRules narrows the board. */
export function resultsForRules(results: ComplianceResults, ruleIds: readonly string[] | null | undefined): ComplianceResults {
  if (!ruleIds) return results;
  const keep = new Set(ruleIds);
  return { ...results, results: results.results.filter((result) => keep.has(result.ruleId)) };
}

/** The tab's story: the Results tab's own data for these records, and what they are. */
export function entityComplianceTab(input: {
  board: TargetBoard | null;
  results: ComplianceResults | null;
  /** The record the page is on, whose tests come first. */
  entityId?: string | null;
  /** Set on a deal: the results are its pre-trade score, and whether nothing is saved yet. */
  proForma?: { nothingSaved: boolean; note?: string | null; hypoRun?: object | null; hypoHowToRead?: string } | null;
}): SurfaceTab {
  const { board, results, entityId = null, proForma = null } = input;
  const howToRead = [ENTITY_COMPLIANCE_TAB_INFO.howToRead, proForma?.hypoHowToRead].filter(Boolean).join(' ');
  if (!board || !results) return { ...ENTITY_COMPLIANCE_TAB_INFO, howToRead, data: null };
  const data = resultsTabData(board, results, entityId);
  return {
    ...ENTITY_COMPLIANCE_TAB_INFO,
    howToRead,
    data: {
      scope: board.entities.map((item) => item.entityName || item.entityCode),
      ...(proForma ? { proForma: true, nothingSaved: proForma.nothingSaved, note: proForma.note ?? null, hypoRun: proForma.hypoRun ?? null } : {}),
      ...data,
    },
  };
}

/**
 * A surface's Compliance tab read off its page: the same queries and builder the panel uses, for
 * these records (with the records under them when includeDescendants), at the caller's dates.
 */
export async function readEntityComplianceTab(
  run: RunQuery,
  input: { domainCode: string; entityIds: string[]; includeDescendants?: boolean; entityId?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; ruleIds?: readonly string[] | null },
): Promise<SurfaceTab> {
  const board = await run<{ complianceTargetBoard: TargetBoard }>(SCOPED_COMPLIANCE_TARGET_BOARD_QUERY, {
    domainCode: input.domainCode, entityIds: input.entityIds, includeDescendants: Boolean(input.includeDescendants),
  });
  if (board.error) throw new Error(board.error.message);
  const whole = board.data?.complianceTargetBoard ?? null;
  const scoped = whole ? boardForRules(whole, input.ruleIds) : null;
  const ids = scoped ? scoped.entities.map((item) => item.entityId) : input.entityIds;
  const dashboard = await run<{ complianceDashboard: ComplianceResults }>(SCOPED_COMPLIANCE_RESULTS_QUERY, {
    asOfDate: input.asOfDate ?? null, knowledgeDate: input.knowledgeDate ?? null, domainCode: input.domainCode, entityIds: ids,
  });
  if (dashboard.error) throw new Error(dashboard.error.message);
  const stored = dashboard.data?.complianceDashboard ?? null;
  return entityComplianceTab({ board: scoped, results: stored ? resultsForRules(stored, input.ruleIds) : null, entityId: input.entityId ?? null });
}
