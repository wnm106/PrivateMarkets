/**
 * Comparing readings.
 *
 *   compareVersions  two readings of one deal (term sheet against the final agreement,
 *                    the original against the state after Amendment 3): each field and
 *                    criterion classed Exact match, Favorable, Minor deviation or Material drift.
 *   scoreDrift       the score at each step of a family, or each reading of one document,
 *                    with what moved it.
 *   comparisonMatrix many deals side by side, one row per criterion and per field.
 */
import { NUMERIC_TYPES, fieldWords, sameReading, valueWords } from './format';
import type {
  Citation, CriterionScore, ExtractedField, FieldMap, Framework, FrameworkField, Playbook, Scorecard, Tier, VarianceClass,
} from './types';

export const VARIANCE_WORDS: Record<VarianceClass, string> = {
  EXACT_MATCH: 'Exact match',
  FAVORABLE: 'Favorable variance',
  MINOR_DEVIATION: 'Minor deviation',
  MATERIAL_DRIFT: 'Material drift',
};

export interface CriterionDelta {
  code: string;
  label: string;
  pillar: string;
  maxPoints: number;
  beforeTier: Tier;
  afterTier: Tier;
  beforePoints: number;
  afterPoints: number;
  delta: number;
  class: VarianceClass;
}

export interface FieldVariance {
  code: string;
  label: string;
  domain: string;
  before: string;
  after: string;
  beforeStatus: string | null;
  afterStatus: string | null;
  class: VarianceClass;
  why: string;
  criteria: string[];
  beforeCitation: Citation | null;
  afterCitation: Citation | null;
}

export interface VersionComparison {
  scoreBefore: number;
  scoreAfter: number;
  scoreDelta: number;
  riskBefore: number;
  riskAfter: number;
  leakageBefore: number | null;
  leakageAfter: number | null;
  counts: Record<VarianceClass, number>;
  criteria: CriterionDelta[];
  /** Fields that differ first, most serious first; then the matches. */
  fields: FieldVariance[];
}

const SEVERITY: Record<VarianceClass, number> = { MATERIAL_DRIFT: 0, MINOR_DEVIATION: 1, FAVORABLE: 2, EXACT_MATCH: 3 };

function criterionClass(before: CriterionScore, after: CriterionScore, materialShortfall: number): VarianceClass {
  const delta = after.points - before.points;
  if (Math.abs(delta) < 1e-9) return 'EXACT_MATCH';
  if (delta > 0) return 'FAVORABLE';
  return -delta / before.maxPoints >= materialShortfall - 1e-9 ? 'MATERIAL_DRIFT' : 'MINOR_DEVIATION';
}

function numericClass(field: FrameworkField, before: number, after: number, materialChange: number): { cls: VarianceClass; why: string } {
  const better = field.better;
  if (!better) return { cls: 'MINOR_DEVIATION', why: 'Changed; the framework does not say which way is better for the lender.' };
  const improved = better === 'higher' ? after > before : after < before;
  if (improved) return { cls: 'FAVORABLE', why: `Moved the way that favors the lender (${better} is better).` };
  const share = before === 0 ? Number.POSITIVE_INFINITY : Math.abs(after - before) / Math.abs(before);
  const threshold = field.materialChange ?? materialChange;
  return share >= threshold - 1e-9
    ? { cls: 'MATERIAL_DRIFT', why: `Moved against the lender by ${Number.isFinite(share) ? `${Math.round(share * 100)}%` : 'more than its whole value'}, at least the ${Math.round(threshold * 100)}% that is material.` }
    : { cls: 'MINOR_DEVIATION', why: `Moved against the lender by ${Math.round(share * 100)}%, under the ${Math.round(threshold * 100)}% that is material.` };
}

const firstCitation = (read: ExtractedField | undefined): Citation | null => read?.citations?.[0] ?? null;

export function compareVersions(input: {
  framework: Framework;
  playbook: Playbook;
  before: { fields: FieldMap; scorecard: Scorecard };
  after: { fields: FieldMap; scorecard: Scorecard };
}): VersionComparison {
  const { framework, playbook, before, after } = input;
  const { materialShortfall, materialChange } = playbook.definition.settings;
  const afterByCode = new Map(after.scorecard.criteria.map((criterion) => [criterion.code, criterion]));
  const criteria: CriterionDelta[] = before.scorecard.criteria.map((left) => {
    const right = afterByCode.get(left.code) ?? left;
    return {
      code: left.code, label: left.label, pillar: left.pillar, maxPoints: left.maxPoints,
      beforeTier: left.tier, afterTier: right.tier, beforePoints: left.points, afterPoints: right.points,
      delta: Math.round((right.points - left.points) * 100) / 100,
      class: criterionClass(left, right, materialShortfall),
    };
  });
  const deltaByCriterion = new Map(criteria.map((criterion) => [criterion.code, criterion]));

  const fields: FieldVariance[] = framework.definition.fields.map((field) => {
    const left = before.fields[field.code];
    const right = after.fields[field.code];
    const inCriteria = framework.definition.criteria.filter((criterion) => criterion.fields.includes(field.code)).map((criterion) => criterion.code);
    const base = {
      code: field.code, label: field.label, domain: field.domain,
      before: fieldWords(left, field), after: fieldWords(right, field),
      beforeStatus: left?.status ?? null, afterStatus: right?.status ?? null,
      criteria: inCriteria, beforeCitation: firstCitation(left), afterCitation: firstCitation(right),
    };
    if (sameReading(left, right)) return { ...base, class: 'EXACT_MATCH' as const, why: 'Both say the same.' };
    // The rubric decides first: a criterion that reads this field and lost or gained points.
    const moved = inCriteria.map((code) => deltaByCriterion.get(code)!).filter((delta) => delta && delta.class !== 'EXACT_MATCH');
    const worst = moved.sort((a, b) => SEVERITY[a.class] - SEVERITY[b.class])[0];
    if (worst) {
      return {
        ...base,
        class: worst.class,
        why: `${worst.label} went from ${worst.beforeTier.toLowerCase()} (${worst.beforePoints}) to ${worst.afterTier.toLowerCase()} (${worst.afterPoints}) of ${worst.maxPoints} points.`,
      };
    }
    if (NUMERIC_TYPES.has(field.type) && left?.status === 'FOUND' && right?.status === 'FOUND' && typeof left.value === 'number' && typeof right.value === 'number') {
      const { cls, why } = numericClass(field, left.value, right.value, materialChange);
      return { ...base, class: cls, why };
    }
    return { ...base, class: 'MINOR_DEVIATION' as const, why: inCriteria.length ? 'Changed, without moving the rubric.' : 'Changed; the rubric does not score it.' };
  });

  fields.sort((a, b) => SEVERITY[a.class] - SEVERITY[b.class]);
  const counts: Record<VarianceClass, number> = { EXACT_MATCH: 0, FAVORABLE: 0, MINOR_DEVIATION: 0, MATERIAL_DRIFT: 0 };
  for (const field of fields) counts[field.class] += 1;
  return {
    scoreBefore: before.scorecard.score,
    scoreAfter: after.scorecard.score,
    scoreDelta: Math.round((after.scorecard.score - before.scorecard.score) * 100) / 100,
    riskBefore: before.scorecard.riskVariance,
    riskAfter: after.scorecard.riskVariance,
    leakageBefore: before.scorecard.leakage.multiple,
    leakageAfter: after.scorecard.leakage.multiple,
    counts,
    criteria,
    fields,
  };
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

export interface DriftPoint {
  key: string;
  label: string;
  /** The date on the axis: the member's effective date, or when the reading was made. */
  date: string | null;
  kind: string;
  score: number;
  rawScore: number;
  riskVariance: number;
  netVariance: number;
  leakageMultiple: number | null;
  capsBinding: string[];
  /** Against the point before. */
  scoreDelta: number | null;
  /** The criteria that moved against the point before, with how many points. */
  moved: Array<{ code: string; label: string; from: Tier; to: Tier; delta: number }>;
}

export function scoreDrift(points: Array<{ key: string; label: string; date: string | null; kind: string; scorecard: Scorecard }>): DriftPoint[] {
  return points.map((point, index) => {
    const prior = index > 0 ? points[index - 1].scorecard : null;
    const priorByCode = new Map((prior?.criteria ?? []).map((criterion) => [criterion.code, criterion]));
    const moved = prior
      ? point.scorecard.criteria
        .map((criterion) => ({ criterion, was: priorByCode.get(criterion.code) }))
        .filter(({ criterion, was }) => was && Math.abs(was.points - criterion.points) > 1e-9)
        .map(({ criterion, was }) => ({ code: criterion.code, label: criterion.label, from: was!.tier, to: criterion.tier, delta: Math.round((criterion.points - was!.points) * 100) / 100 }))
      : [];
    return {
      key: point.key,
      label: point.label,
      date: point.date,
      kind: point.kind,
      score: point.scorecard.score,
      rawScore: point.scorecard.rawScore,
      riskVariance: point.scorecard.riskVariance,
      netVariance: point.scorecard.netVariance,
      leakageMultiple: point.scorecard.leakage.multiple,
      capsBinding: point.scorecard.caps.filter((cap) => cap.binding).map((cap) => cap.label),
      scoreDelta: prior ? Math.round((point.scorecard.score - prior.score) * 100) / 100 : null,
      moved,
    };
  });
}

// ---------------------------------------------------------------------------
// Many deals side by side
// ---------------------------------------------------------------------------

export interface MatrixColumn {
  documentId: string;
  title: string;
  /** The state or document the column scores: "As of Amendment No. 3". */
  basis: string;
  scorecard: Scorecard;
  fields: FieldMap;
}

export interface MatrixCell {
  documentId: string;
  text: string;
  status: string | null;
  tier?: Tier;
  points?: number;
  materialDrift?: boolean;
  citation: Citation | null;
  /** The document the value comes from, when an amendment set it. */
  fromDocumentId: string | null;
  fromDocumentTitle: string | null;
}

export interface MatrixRow {
  kind: 'criterion' | 'field';
  code: string;
  label: string;
  group: string;
  groupLabel: string;
  houseText: string | null;
  cells: MatrixCell[];
  /** How many different values the row holds across the deals. */
  distinct: number;
  /** For a field row, its type (usd, bps, pct...). Null for a criterion. */
  fieldType: string | null;
  /** For a numeric field: the lowest, middle and highest stated value. */
  spread: { min: number; median: number; max: number } | null;
  /** The spread in the field's unit: "$25m / $50m / $75m". */
  spreadText: string | null;
  /** Deals short of the house by a material share on this criterion. */
  materialDrifts: number;
}

/** Deals compared at once. */
export const COMPARE_LIMIT = 12;

export interface ComparisonMatrix {
  columns: Array<{
    documentId: string; title: string; basis: string; score: number; rawScore: number; maxScore: number; houseScore: number;
    riskVariance: number; riskBand: string | null; netVariance: number; leakageMultiple: number | null; leakageBand: string | null;
    materialDrifts: number; capsBinding: string[];
    pillars: Array<{ label: string; points: number; maxPoints: number; housePoints: number }>;
    caps: Array<{ label: string; cap: number; binding: boolean }>;
    leakage: { totalUsd: number | null; ebitda: number | null; ebitdaSource: string; unlimited: boolean; incomplete: boolean; lines: Array<{ label: string; capacityUsd: number | null; unlimited: boolean; how: string }> };
  }>;
  rows: MatrixRow[];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function comparisonMatrix(framework: Framework, playbook: Playbook | null, columns: MatrixColumn[]): ComparisonMatrix {
  const definition = framework.definition;
  const pillarLabel = new Map(definition.pillars.map((pillar) => [pillar.code, pillar.label]));
  const domainLabel = new Map(definition.domains.map((domain) => [domain.code, domain.label]));
  const rows: MatrixRow[] = [];

  for (const criterion of definition.criteria) {
    const cells: MatrixCell[] = columns.map((column) => {
      const scored = column.scorecard.criteria.find((item) => item.code === criterion.code)!;
      const evidence = criterion.fields.map((code) => column.fields[code]).find((read) => read?.citations?.length);
      return {
        documentId: column.documentId,
        text: `${scored.tierLabel} (${scored.points} of ${scored.maxPoints})`,
        status: scored.tier,
        tier: scored.tier,
        points: scored.points,
        materialDrift: scored.materialDrift,
        citation: evidence?.citations[0] ?? null,
        fromDocumentId: evidence && 'documentId' in evidence ? evidence.documentId : null,
        fromDocumentTitle: evidence && 'documentTitle' in evidence ? evidence.documentTitle : null,
      };
    });
    const houseTier = playbook?.definition.targets[criterion.code];
    rows.push({
      kind: 'criterion', code: criterion.code, label: criterion.label, group: criterion.pillar, groupLabel: pillarLabel.get(criterion.pillar) ?? criterion.pillar,
      houseText: houseTier ? `${criterion.tiers.find((tier) => tier.tier === houseTier)?.label ?? houseTier}` : null,
      cells,
      distinct: new Set(cells.map((cell) => cell.tier)).size,
      fieldType: null,
      spread: null,
      spreadText: null,
      materialDrifts: cells.filter((cell) => cell.materialDrift).length,
    });
  }

  for (const field of definition.fields) {
    const cells: MatrixCell[] = columns.map((column) => {
      const read = column.fields[field.code];
      return {
        documentId: column.documentId,
        text: fieldWords(read, field),
        status: read?.status ?? null,
        citation: read?.citations?.[0] ?? null,
        fromDocumentId: read && 'documentId' in read ? read.documentId : null,
        fromDocumentTitle: read && 'documentTitle' in read ? read.documentTitle : null,
      };
    });
    const numbers = columns
      .map((column) => column.fields[field.code])
      .filter((read) => read?.status === 'FOUND' && typeof read.value === 'number')
      .map((read) => read!.value as number);
    const spread = NUMERIC_TYPES.has(field.type) && numbers.length ? { min: Math.min(...numbers), median: median(numbers), max: Math.max(...numbers) } : null;
    rows.push({
      kind: 'field', code: field.code, label: field.label, group: field.domain, groupLabel: domainLabel.get(field.domain) ?? field.domain,
      houseText: null,
      cells,
      distinct: new Set(cells.map((cell) => cell.text)).size,
      fieldType: field.type,
      spread,
      spreadText: spread ? [spread.min, spread.median, spread.max].map((value) => valueWords(value, field)).join(' / ') : null,
      materialDrifts: 0,
    });
  }

  return {
    columns: columns.map((column) => ({
      documentId: column.documentId,
      title: column.title,
      basis: column.basis,
      score: column.scorecard.score,
      rawScore: column.scorecard.rawScore,
      houseScore: column.scorecard.houseScore,
      riskVariance: column.scorecard.riskVariance,
      riskBand: column.scorecard.riskBand?.label ?? null,
      netVariance: column.scorecard.netVariance,
      leakageMultiple: column.scorecard.leakage.multiple,
      leakageBand: column.scorecard.leakage.band?.label ?? null,
      materialDrifts: column.scorecard.materialDrifts,
      capsBinding: column.scorecard.caps.filter((cap) => cap.binding).map((cap) => cap.label),
      maxScore: column.scorecard.maxScore,
      pillars: column.scorecard.pillars.map((pillar) => ({ label: pillar.label, points: pillar.points, maxPoints: pillar.maxPoints, housePoints: pillar.housePoints })),
      caps: column.scorecard.caps.map((cap) => ({ label: cap.label, cap: cap.cap, binding: cap.binding })),
      leakage: {
        totalUsd: column.scorecard.leakage.totalUsd,
        ebitda: column.scorecard.leakage.ebitda.value,
        ebitdaSource: column.scorecard.leakage.ebitda.detail,
        unlimited: column.scorecard.leakage.unlimited,
        incomplete: column.scorecard.leakage.incomplete,
        lines: column.scorecard.leakage.lines.map((line) => ({ label: line.label, capacityUsd: line.capacityUsd, unlimited: line.unlimited, how: line.how })),
      },
    })),
    rows,
  };
}
