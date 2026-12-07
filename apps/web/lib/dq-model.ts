/** What the data quality dashboard reads, and how it writes a date, a percentage and a type. */
import type { ScoreWeights } from './dq-scores';

export interface EntityRef {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

export interface MeasureShift extends EntityRef {
  previousValue: string | null;
  currentValue: string | null;
}

export interface AvailabilityDetailData {
  missingEntities: EntityRef[];
  resolvedEntities: MeasureShift[];
  introducedEntities: MeasureShift[];
}

export interface ConsensusConflict {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
  attributeCode: string;
  attributeName: string;
  goldenSourceCode: string;
  goldenSourceName: string;
  goldenValue: string | null;
  sourceCode: string;
  sourceName: string;
  value: string | null;
}

export interface StaleAttribute {
  entityId: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
  attributeCode: string;
  attributeName: string;
  sourceCode: string;
  sourceName: string;
  value: string | null;
  receivedAt: string;
  ageDays: number;
}

export interface StaleReport {
  olderThanDays: number;
  asOfDate: string;
  count: number;
  attributes: StaleAttribute[];
}

export interface OverrideMatch extends EntityRef {
  attributeCode: string;
  attributeName: string;
  overrideValue: string;
  overrideReason: string | null;
  prioritySourceCode: string | null;
  prioritySourceName: string | null;
  priorityValue: string | null;
  ready: boolean;
}

export interface Dashboard {
  fromDate: string;
  toDate: string;
  domains: string[];
  summary: {
    entityCount: number;
    requiredSlots: number;
    populatedSlots: number;
    missingSlots: number;
    entitiesMissingRequired: number;
    availabilityPercent: number | null;
    rulesEvaluated: number;
    passingChecks: number;
    failingChecks: number;
    entitiesFailingRules: number;
    qualityPercent: number | null;
    changedAttributeCount: number;
    changedEntityCount: number;
    attributeChangeCount: number;
    clearEntityCount: number;
    availabilityResolvedCount: number;
    availabilityIntroducedCount: number;
    qualityResolvedCount: number;
    qualityIntroducedCount: number;
    overrideMatchCount: number;
  };
  availability: Array<{
    attributeCode: string;
    attributeName: string;
    domainCode: string | null;
    requiredCount: number;
    missingCount: number;
    availabilityPercent: number | null;
    resolvedCount: number;
    introducedCount: number;
  }>;
  quality: Array<{
    ruleId: string;
    ruleCode: string;
    ruleName: string;
    ruleType: string;
    severity: string;
    domainCode: string | null;
    ruleExpression: string;
    ruleDescription: string | null;
    attributeCode: string | null;
    attributeName: string | null;
    evaluated: boolean;
    evaluationMessage: string | null;
    entityCount: number;
    failingCount: number;
    passingCount: number;
    acceptedCount: number;
    failingEntities: Array<EntityRef & { attributeCode: string | null; attributeName: string | null; message: string | null; actualValue: string | null }>;
    acceptedEntities: Array<EntityRef & { status: string; notes: string | null }>;
    resolvedCount: number;
    introducedCount: number;
    resolvedEntities: MeasureShift[];
    introducedEntities: MeasureShift[];
  }>;
  overrideMatches: OverrideMatch[];
  scores: ScoreWeights | null;
  entityTypeScores: Array<ScoreWeights & { domainCode: string | null; entityCount: number }> | null;
  consensusConflicts: ConsensusConflict[];
  trajectory: Array<{
    attributeCode: string;
    attributeName: string;
    domainCode: string | null;
    changeCount: number;
    changes: Array<EntityRef & { previousValue: string | null; currentValue: string | null }>;
  }>;
  /** Loaded only once the Entity view has been opened. */
  entities?: Array<{
    id: string;
    entityCode: string;
    entityName: string;
    domainCode: string;
    requiredCount: number;
    missingCount: number;
    availabilityPercent: number | null;
    missingAttributes: Array<{ attributeCode: string; attributeName: string }>;
    ruleCount: number;
    failingRuleCount: number;
    qualityPercent: number | null;
    failingRules: Array<{
      ruleId: string;
      ruleCode: string;
      ruleName: string;
      severity: string;
      attributeCode: string | null;
      attributeName: string | null;
      message: string | null;
      actualValue: string | null;
    }>;
    acceptedRules: Array<{
      ruleId: string;
      ruleCode: string;
      ruleName: string;
      severity: string;
      attributeCode: string | null;
      attributeName: string | null;
      status: string;
      notes: string | null;
    }>;
    changeCount: number;
    changes: Array<{
      attributeCode: string;
      attributeName: string;
      previousValue: string | null;
      currentValue: string | null;
    }>;
    availabilityResolvedCount: number;
    availabilityIntroducedCount: number;
    qualityResolvedCount: number;
    qualityIntroducedCount: number;
    overrideMatchCount: number;
    overrideCount: number;
    availabilityPassing: number;
    availabilityApplicable: number;
    qualityPassing: number;
    qualityApplicable: number;
    freshnessPassing: number;
    freshnessApplicable: number;
    consensusPassing: number;
    consensusApplicable: number;
    waivedChecks: number;
  }>;
}

export type QualityEntity = NonNullable<Dashboard['entities']>[number];

export function parseIso(iso: string) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

export function formatDay(iso: string) {
  return parseIso(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * An entity type's name, as this client calls it. `names` is the client's catalog
 * (`domainTypes`), where a type may have been renamed; without it the code is
 * title-cased. Never show the raw code where a client name exists.
 */
export function domainLabel(code?: string | null, names?: Record<string, string>) {
  if (!code) return '—';
  return names?.[code] || names?.[code.toUpperCase()] || code.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function formatPercent(value: number | null | undefined) {
  if (value == null || Number.isNaN(value)) return '—';
  if (value > 0 && value < 100 && value >= 99.95) return '99.9%';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function displayValue(value: string | null | undefined) {
  if (value == null || value === '') return '—';
  return value;
}
