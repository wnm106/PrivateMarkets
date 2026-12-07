import { formatAttributeDisplay, type AttributeDisplay } from '@/lib/attribute-display';

const NUMERIC_TYPES = new Set(['NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL', 'FLOAT', 'NUMERIC']);

export function formatAttributeValue(value: string, dataType?: string, meta?: AttributeDisplay | null): string {
  if (!value || value === '—') return value || '—';
  return formatAttributeDisplay(value, {
    dataType: meta?.dataType || dataType,
    displayFormat: meta?.displayFormat,
    numericPrecision: meta?.numericPrecision,
    unitOfMeasure: meta?.unitOfMeasure,
    referenceDomainCode: meta?.referenceDomainCode,
  }) || value;
}

export function isNumericAttribute(dataType?: string): boolean {
  return Boolean(dataType && NUMERIC_TYPES.has(dataType.toUpperCase()));
}

/** Where a stored value was read from in an uploaded file: the upload, the cell, and its box on the page. */
export interface SourceDocument {
  instanceId: string;
  /** Null when the server could not name the file; the screen asks the upload's route. */
  fileName: string | null;
  tableId?: string | null;
  row?: number | null;
  column?: string | null;
  page?: number | null;
  x?: number | null;
  y?: number | null;
  w?: number | null;
  h?: number | null;
  precision?: string | null;
}

export interface CompetingValue {
  source: string;
  sourceName: string;
  value: string;
  precedenceRank: number;
  validFrom: string;
  validTo: string;
  confidenceScore: number | null;
  receivedAt?: string | null;
  /** The file and place on the page this value was read from, when it came from an upload. */
  document?: SourceDocument | null;
  /** The gating quality rule holding this value out of the golden record, when it is held. */
  heldBy?: HeldBy | null;
}

/** A source value held at the gate: it fails a gating data quality rule, so the next source won. */
export interface HeldBy {
  ruleCode: string;
  ruleName: string;
  message?: string | null;
  status?: string | null;
}

export interface FieldData {
  label: string;
  attributeCode?: string;
  dataType?: string;
  value: string;
  source: string;
  conflict?: boolean;
  alt?: number;
  standardized?: boolean;
  /** Precedence rank for the current golden source (lower = higher priority) */
  precedenceRank?: number;
  /** All competing source values with their precedence ranks */
  competingValues?: CompetingValue[];
  /** When the prevailing source last delivered this value. */
  receivedAt?: string | null;
  /** The resolution rule that determined the golden value */
  resolutionRule?: string;
  /** True when the attribute is produced by a calculation rather than a feed. */
  calculated?: boolean;
  formula?: string;
  /** Source that supplied the number currently shown, when it is not the formula result. */
  storedSourceName?: string;
  /** False when the attribute register marks the field read-only. */
  editable?: boolean;
  /** The source pinned for this field on the record, if any. */
  pinnedSource?: PinnedSource | null;
}

/** A source pinned for one record's field: it wins after an open manual value while it holds a value. */
export interface PinnedSource {
  sourceCode: string;
  reason: string;
  pinnedBy?: string | null;
  pinnedAt?: string | null;
  /** False while the pinned source has no value and the sequence decides. */
  inForce?: boolean | null;
  /** The gating rule holding the pinned source's value, when it is held. */
  heldBy?: string | null;
}

export interface LineageField {
  attributeCode: string;
  attributeName?: string | null;
  currentValue?: string | null;
  resolutionRule?: string | null;
  pinnedSource?: PinnedSource | null;
  competingValues?: Array<{
    source: string;
    sourceName: string;
    value: string | null;
    precedenceRank: number;
    validFrom: string;
    validTo: string;
    confidenceScore: number | null;
    receivedAt?: string | null;
    document?: SourceDocument | null;
    heldBy?: HeldBy | null;
  }>;
}

/** Own-entity attribute columns. Dotted codes belong to a related record. */
export function isRowAttributeCode(code: string): boolean {
  return Boolean(code) && !code.includes('.') && code !== 'entity_code' && code !== 'entity_name' && code !== 'domain_code';
}

export function fieldFromLineage(
  lineage: LineageField | null | undefined,
  meta: {
    label: string;
    attributeCode: string;
    dataType?: string;
    calculated?: boolean;
    formula?: string;
  },
): FieldData {
  const values: CompetingValue[] = (lineage?.competingValues || []).map((cv) => ({
    source: (typeof cv.source === 'string' ? cv.source : 'manual').toLowerCase(),
    sourceName: cv.sourceName,
    value: cv.value == null || cv.value === '' ? '—' : String(cv.value),
    precedenceRank: cv.precedenceRank,
    validFrom: cv.validFrom,
    validTo: cv.validTo,
    confidenceScore: cv.confidenceScore,
    receivedAt: cv.receivedAt,
    document: cv.document ?? null,
    heldBy: cv.heldBy ?? null,
  }));
  const current = lineage?.currentValue;
  const winner = (current != null && current !== ''
    ? values.find((cv) => cv.value === String(current) && !cv.heldBy)
    : undefined) || values.find((cv) => cv.value && cv.value !== '—' && !cv.heldBy) || values[0];
  const resolved = current != null && current !== '' ? String(current) : '—';
  return {
    label: meta.label,
    attributeCode: meta.attributeCode,
    dataType: meta.dataType,
    value: resolved,
    source: winner?.source || 'manual',
    calculated: meta.calculated,
    formula: meta.formula,
    storedSourceName: winner?.sourceName,
    precedenceRank: winner?.precedenceRank,
    receivedAt: winner?.receivedAt,
    competingValues: values,
    resolutionRule: meta.formula || lineage?.resolutionRule || undefined,
    pinnedSource: lineage?.pinnedSource ?? null,
  };
}
